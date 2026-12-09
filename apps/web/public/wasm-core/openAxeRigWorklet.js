/**
 * The single "rig" AudioWorkletProcessor (issue #55): owns ONE openaxe_core
 * module and ONE openaxe_graph, and drives the whole rig inside it through
 * the existing C ABI - add/remove/move/connect/disconnect, params by symbol,
 * per-block trims, bypass, the master bus, NAM model loading, IR convolution
 * and the reverb/delay algorithm switches. This replaces the per-effect
 * worklets (openAxeEffectBase.js + the 12 effect/amp/cab worklets), each of
 * which previously instantiated its own module and its own one-block graph.
 *
 * Everything the web path used to own as Web Audio plumbing - the left-to-right
 * connection rules, mixer summing, splitter fan-out, per-input level/pan,
 * per-output level, trims, bypass, master bus, metering - now lives in the core
 * (graph_rig.cpp / graph_validation.cpp / engine.cpp), so this worklet is just
 * a thin message -> C ABI dispatcher around one graph plus the single-buffer
 * process() loop. A plugin (issue #16) presents the same rig because all of it
 * is C++.
 *
 * Threading: AudioWorklet delivers port messages and process() on the same
 * audio thread, never concurrently, so graph mutations are serialised against
 * process() by construction - no suspend handshake is needed on the web path
 * (contrast the desktop bridge, which suspends RtAudio around mutations). The
 * one cost is that parsing a multi-megabyte NAM model or IR on the port handler
 * briefly blocks rendering, exactly as the old per-effect worklets did.
 *
 * Every operation that must return a result (connect rejection reasons, model
 * info) is a request-reply: the message carries an `id` and the worklet posts a
 * reply with the same id, which is how the TS side awaits it (see
 * RigWorkletNode.ts). Param/trim/bypass/master writes are fire-and-forget.
 */

// Emscripten's runtime uses performance.now() for monotonic time (backing
// AudioEngine::Process's CPU-load timer). AudioWorkletGlobalScope has
// `performance` per spec in real browsers, but not every environment agrees,
// so this stays a no-op almost everywhere and a safety net where it's missing.
if (typeof performance === 'undefined') {
  globalThis.performance = { now: () => Date.now() }
}

import createModule from './openaxe_core.js'

// Web Audio's render quantum is fixed at 128 frames - not configurable.
export const FRAMES = 128

// packages/core/include/openaxe/api.h rail sentinels - the JS side maps the
// 'IN'/'OUT' grid rails onto these before sending a connect.
const IN_RAIL = -1
const OUT_RAIL = -2

// packages/core/include/openaxe/api.h ReverbControl / ReverbAlgorithm. Reverb
// blocks are driven through the core's ReverbControl mapping (the UI's
// roomSize/damping/width/... are abstractions, not symbols), mirroring the
// desktop bridge's ReverbControlFor.
//
// The reverb *kind* ordinal is NOT written here. It used to be, as
// `REVERB_KIND = 8`, and when #330 deleted the ping-pong-delay kind and
// shifted reverb 9 -> 8 this file kept saying 9 - which is OPENAXE_BLOCK_AMP.
// The `kindByJs.get(...) === REVERB_KIND` guards below therefore never
// matched, and every reverb knob and the algorithm switch were silently
// dropped for as long as that drift stood. The ordinal now arrives from
// RigWorkletNode's KIND_TO_CORE through processorOptions, so there is exactly
// one table on the web side, and rigWorkletKinds.test.ts asserts that table
// against api.h.
const REVERB_KIND_FALLBACK = 8
const REVERB_CONTROL = {
  roomSize: 0,
  damping: 1,
  width: 2,
  predelay: 3,
  spin: 4,
  wander: 5,
  earlySend: 6,
  dryLevel: 7,
}
const REVERB_ALGORITHM = {
  hall: 0,
  room: 1,
  plate: 2,
  'early-reflections': 3,
  spring: 4,
  cloud: 5,
}

const BYTES_PER_FLOAT = 4

// The single render-quantum scratch: one pair of stereo in/out buffers shared
// across the whole graph, sized for FRAMES. The graph's internal stereo pair is
// what openaxe_process reads/writes.
const MAX_BLOCKS = 64

class OpenAxeRigProcessor extends AudioWorkletProcessor {
  constructor(options) {
    super()
    this.module = null
    this.graph = null
    this.disposed = false
    // jsId (from the store) -> core int block id, and jsEdgeId -> core edge id.
    // The core speaks ints; the web speaks stable strings so presets and the
    // store never renumber.
    this.blockByJs = new Map()
    this.kindByJs = new Map()
    this.edgeByJs = new Map()
    // Staged graph under construction (issue #367): built by stageBegin into
    // a second core graph, made live by stageCommit's crossfade. Parallel id
    // maps so the staged build never touches the live rig's bookkeeping; on
    // a successful commit the live maps are replaced by these wholesale.
    this.staged = null
    this.stagedBlockByJs = new Map()
    this.stagedKindByJs = new Map()
    this.stagedEdgeByJs = new Map()
    // Last reported peak per js block id, read by the meter poll.
    this.meters = new Map()
    // The graph's block count is bounded by the store, but we keep it under a
    // ceiling so the meter map can't grow unbounded if a driver leaks blocks.
    this.maxBlocks = MAX_BLOCKS

    // Which OpenAxeBlockKind ordinal means "reverb", handed over by
    // RigWorkletNode rather than duplicated here - see REVERB_KIND_FALLBACK.
    const injectedReverbKind = options?.processorOptions?.reverbKind
    this.reverbKind =
      typeof injectedReverbKind === 'number' ? injectedReverbKind : REVERB_KIND_FALLBACK

    // The TS wrapper (RigWorkletNode) stream-compiles the .wasm on the main
    // thread (WebAssembly.compileStreaming, so download and compilation overlap)
    // and hands the compiled Module over via processorOptions - AudioWorklet-
    // GlobalScope can't be trusted to have fetch(), same dance as the old
    // per-effect worklets and neural-amp-modeler-wasm. Instantiating from a
    // Module (not raw bytes) skips a second compile inside the worklet.
    this.port.onmessage = (event) => this.handleMessage(event.data)
    const wasmModule = options.processorOptions.wasmModule
    this.ready = createModule({
      instantiateWasm(imports, successCallback) {
        WebAssembly.instantiate(wasmModule, imports).then((instance) => {
          successCallback(instance, wasmModule)
        })
        return {} // signals async instantiation - see Emscripten's instantiateWasm contract
      },
    }).then((module) => {
      this.module = module
      this.graph = module._openaxe_graph_create()
      // One reset arms the whole graph; topology mutations (add/remove/connect)
      // are handled by the core's own RecomputeRouting on each ABI call, so no
      // further reset is needed after the initial one.
      module._openaxe_reset(this.graph, sampleRate, FRAMES)

      this.inL = module._malloc(FRAMES * BYTES_PER_FLOAT)
      this.inR = module._malloc(FRAMES * BYTES_PER_FLOAT)
      this.outL = module._malloc(FRAMES * BYTES_PER_FLOAT)
      this.outR = module._malloc(FRAMES * BYTES_PER_FLOAT)
      this.inPtrs = module._malloc(8)
      this.outPtrs = module._malloc(8)
      module.HEAPU32.set([this.inL, this.inR], this.inPtrs >> 2)
      module.HEAPU32.set([this.outL, this.outR], this.outPtrs >> 2)
      this.silence = new Float32Array(FRAMES)
      // Backing-track player (issue #205): a separate core handle rendered
      // after the rig into the same output buffers. Optional so an older
      // WASM artifact without the symbols still runs the rig.
      this.player = null
      if (typeof module._openaxe_player_create === 'function') {
        // Never let the player take the rig down with it.
        try {
          this.player = module._openaxe_player_create()
          module._openaxe_player_reset(this.player, sampleRate, FRAMES)
        } catch (error) {
          this.player = null
          console.error('[rig] backing-track player unavailable:', error)
        }
      }
    })
  }

  /** Map a store block id or rail string to a core int id, or null. */
  toCoreBlock(js, blocks) {
    if (js === 'IN') return IN_RAIL
    if (js === 'OUT') return OUT_RAIL
    const id = (blocks ?? this.blockByJs).get(js)
    return id === undefined ? null : id
  }

  /**
   * Resolve which graph a message targets: the live graph, or the staged
   * graph under construction when `stage: true` (issue #367). Returns null
   * (filling reply.error) when a staged target is requested but no staged
   * graph exists - the caller must stageBegin first.
   */
  graphContext(message, reply) {
    if (!message.stage) {
      return {
        graph: this.graph,
        blocks: this.blockByJs,
        kinds: this.kindByJs,
        edges: this.edgeByJs,
      }
    }
    if (this.staged === null || this.disposed) {
      reply.error = 'no staged graph - call stageBegin first'
      return null
    }
    return {
      graph: this.staged,
      blocks: this.stagedBlockByJs,
      kinds: this.stagedKindByJs,
      edges: this.stagedEdgeByJs,
    }
  }

  /** Resolve a param symbol to its core index for a block, or -1 if unknown. */
  paramIndex(module, graph, coreBlock, symbol) {
    // A handful of the UI's param keys are camelCase where the core's symbol is
    // snake_case (issue #41) - the amp's slim-size and the cab's IR mix and
    // post-IR cuts kept their camelCase keys, so translate here to match the
    // desktop bridge's CoreSymbolAliasFor.
    if (symbol === 'slimSize') symbol = 'slim_size'
    else if (symbol === 'irMix') symbol = 'ir_mix'
    else if (symbol === 'lowCut') symbol = 'low_cut'
    else if (symbol === 'highCut') symbol = 'high_cut'
    const count = module._openaxe_block_param_count(graph, coreBlock)
    for (let i = 0; i < count; i++) {
      const namePtr = module._malloc(4)
      const symbolPtr = module._malloc(4)
      const minPtr = module._malloc(4)
      const maxPtr = module._malloc(4)
      const unitPtr = module._malloc(4)
      let found = false
      try {
        const ok = module._openaxe_block_param_info(
          graph,
          coreBlock,
          i,
          namePtr,
          symbolPtr,
          minPtr,
          maxPtr,
          unitPtr,
        )
        if (ok) {
          const symPtr = module.HEAPU32[symbolPtr >> 2]
          if (symPtr && module.UTF8ToString(symPtr) === symbol) found = true
        }
      } finally {
        module._free(namePtr)
        module._free(symbolPtr)
        module._free(minPtr)
        module._free(maxPtr)
        module._free(unitPtr)
      }
      if (found) return i
    }
    return -1
  }

  async handleMessage(message) {
    if (!message || typeof message.type !== 'string') return
    // Messages can arrive before WASM instantiation finishes; awaiting the
    // readiness promise keeps ordering rather than dropping them.
    try {
      await this.ready
    } catch {
      return
    }
    const reply = message.id === undefined ? null : { id: message.id, ok: false }
    const module = this.module
    if (!module || this.disposed) {
      if (reply) {
        reply.error = 'this rig worklet is not ready or has been disposed'
        this.port.postMessage(reply)
      }
      return
    }

    try {
      switch (message.type) {
        case 'addBlock': {
          const ctx = this.graphContext(message, reply)
          if (!ctx) break
          if (ctx.blocks.has(message.block)) {
            reply.ok = true
            break
          }
          if (ctx.blocks.size >= this.maxBlocks) {
            reply.error = 'block limit reached'
            break
          }
          const coreBlock = module._openaxe_add_block(
            ctx.graph,
            message.kind,
            message.row,
            message.col,
          )
          ctx.blocks.set(message.block, coreBlock)
          ctx.kinds.set(message.block, message.kind)
          if (!message.stage) this.meters.set(message.block, 0)
          reply.ok = true
          break
        }
        case 'removeBlock': {
          const ctx = this.graphContext(message, reply)
          if (!ctx) break
          const coreBlock = this.toCoreBlock(message.block, ctx.blocks)
          if (coreBlock !== null && coreBlock >= 0) {
            module._openaxe_remove_block(ctx.graph, coreBlock)
          }
          ctx.blocks.delete(message.block)
          ctx.kinds.delete(message.block)
          if (!message.stage) this.meters.delete(message.block)
          reply.ok = true
          break
        }
        case 'moveBlock': {
          const ctx = this.graphContext(message, reply)
          if (!ctx) break
          const coreBlock = this.toCoreBlock(message.block, ctx.blocks)
          if (coreBlock !== null && coreBlock >= 0) {
            module._openaxe_move_block(ctx.graph, coreBlock, message.row, message.col)
          }
          reply.ok = true
          break
        }
        case 'connect': {
          const ctx = this.graphContext(message, reply)
          if (!ctx) break
          const from = this.toCoreBlock(message.fromId, ctx.blocks)
          const to = this.toCoreBlock(message.toId, ctx.blocks)
          if (from === null || to === null) {
            reply.error = 'unknown block'
            break
          }
          const edgeId = module._openaxe_connect(
            ctx.graph,
            from,
            message.fromPort,
            to,
            message.toPort,
          )
          if (edgeId < 0) {
            reply.error = 'connection rejected by the core'
            break
          }
          ctx.edges.set(message.edgeId, edgeId)
          reply.ok = true
          break
        }
        case 'disconnect': {
          const ctx = this.graphContext(message, reply)
          if (!ctx) break
          const coreEdge = ctx.edges.get(message.edgeId)
          if (coreEdge !== undefined) {
            module._openaxe_disconnect(ctx.graph, coreEdge)
            ctx.edges.delete(message.edgeId)
          }
          reply.ok = true
          break
        }
        case 'setParam': {
          const ctx = this.graphContext(message, reply)
          if (!ctx) break
          const coreBlock = this.toCoreBlock(message.block, ctx.blocks)
          if (coreBlock !== null && coreBlock >= 0) {
            // Reverb blocks: the UI's control names (roomSize/damping/width/
            // predelay/spin/wander/earlySend/dryLevel) are per-algorithm
            // abstractions, not core symbols - route them through the core's
            // ReverbControl mapping, exactly as the desktop bridge does.
            const reverbControl = REVERB_CONTROL[message.key]
            if (reverbControl !== undefined && ctx.kinds.get(message.block) === this.reverbKind) {
              module._openaxe_set_reverb_control(ctx.graph, coreBlock, reverbControl, message.value)
            } else {
              const index = this.paramIndex(module, ctx.graph, coreBlock, message.key)
              if (index >= 0) module._openaxe_set_param(ctx.graph, coreBlock, index, message.value)
            }
          }
          if (reply) reply.ok = true
          break
        }
        case 'setReverbAlgorithm': {
          const ctx = this.graphContext(message, reply)
          if (!ctx) break
          const coreBlock = this.toCoreBlock(message.block, ctx.blocks)
          if (coreBlock !== null && coreBlock >= 0) {
            const algo = REVERB_ALGORITHM[message.algorithm]
            if (algo !== undefined && ctx.kinds.get(message.block) === this.reverbKind) {
              module._openaxe_set_reverb_algorithm(ctx.graph, coreBlock, algo)
            }
          }
          if (reply) reply.ok = true
          break
        }
        case 'setBypass': {
          const ctx = this.graphContext(message, reply)
          if (!ctx) break
          const coreBlock = this.toCoreBlock(message.block, ctx.blocks)
          if (coreBlock !== null && coreBlock >= 0) {
            module._openaxe_set_bypass(ctx.graph, coreBlock, message.bypassed ? 1 : 0)
          }
          if (reply) reply.ok = true
          break
        }
        case 'setTrim': {
          const ctx = this.graphContext(message, reply)
          if (!ctx) break
          const coreBlock = this.toCoreBlock(message.block, ctx.blocks)
          if (coreBlock !== null && coreBlock >= 0) {
            if (typeof message.input === 'number') {
              module._openaxe_set_block_input_trim(ctx.graph, coreBlock, message.input)
            }
            if (typeof message.output === 'number') {
              module._openaxe_set_block_output_trim(ctx.graph, coreBlock, message.output)
            }
          }
          if (reply) reply.ok = true
          break
        }
        case 'setMasterLevel':
          module._openaxe_set_master_level(this.graph, message.level)
          if (reply) reply.ok = true
          break
        case 'setMasterMuted':
          module._openaxe_set_master_muted(this.graph, message.muted ? 1 : 0)
          if (reply) reply.ok = true
          break
        case 'setTunerMuted':
          module._openaxe_set_tuner_muted(this.graph, message.tunerMuted ? 1 : 0)
          if (reply) reply.ok = true
          break
        case 'loadModel': {
          const ctx = this.graphContext(message, reply)
          if (!ctx) break
          const coreBlock = this.toCoreBlock(message.block, ctx.blocks)
          if (coreBlock === null || coreBlock < 0) {
            reply.error = 'unknown block'
            break
          }
          const bytes = new Uint8Array(message.bytes, 0, message.byteLength)
          const ok = this.loadModelJson(module, ctx.graph, coreBlock, bytes)
          if (!ok) {
            reply.error = 'the core rejected this model file'
            break
          }
          if (typeof message.slimSize === 'number') {
            const slim = this.paramIndex(module, ctx.graph, coreBlock, 'slim_size')
            if (slim >= 0) module._openaxe_set_param(ctx.graph, coreBlock, slim, message.slimSize)
          }
          reply.info = this.readModelInfo(module, ctx.graph, coreBlock)
          reply.ok = true
          break
        }
        case 'unloadModel': {
          const ctx = this.graphContext(message, reply)
          if (!ctx) break
          const coreBlock = this.toCoreBlock(message.block, ctx.blocks)
          if (coreBlock !== null && coreBlock >= 0) {
            module._openaxe_unload_nam_model(ctx.graph, coreBlock)
          }
          reply.ok = true
          break
        }
        case 'setSlimSize': {
          const ctx = this.graphContext(message, reply)
          if (!ctx) break
          const coreBlock = this.toCoreBlock(message.block, ctx.blocks)
          if (coreBlock !== null && coreBlock >= 0) {
            const slim = this.paramIndex(module, ctx.graph, coreBlock, 'slim_size')
            if (slim >= 0) module._openaxe_set_param(ctx.graph, coreBlock, slim, message.value)
          }
          reply.ok = true
          break
        }
        case 'loadIr': {
          const ctx = this.graphContext(message, reply)
          if (!ctx) break
          const coreBlock = this.toCoreBlock(message.block, ctx.blocks)
          if (coreBlock === null || coreBlock < 0) {
            reply.error = 'unknown block'
            break
          }
          // The samples arrive as a Float32Array of mono audio at the graph's
          // rate (the main thread decoded the buffer with decodeAudioData and
          // resampled to the context rate). Copy into WASM, install, and free -
          // openaxe_load_ir copies the samples itself, so the temp is
          // disposable immediately.
          const samples = message.samples
          if (!samples || samples.length === 0) {
            module._openaxe_load_ir(ctx.graph, coreBlock, 0, 0)
            break
          }
          const ptr = module._malloc(samples.length * BYTES_PER_FLOAT)
          try {
            module.HEAPF32.set(samples, ptr >> 2)
            module._openaxe_load_ir(ctx.graph, coreBlock, ptr, samples.length)
          } finally {
            module._free(ptr)
          }
          reply.ok = true
          break
        }
        case 'unloadIr': {
          const ctx = this.graphContext(message, reply)
          if (!ctx) break
          const coreBlock = this.toCoreBlock(message.block, ctx.blocks)
          if (coreBlock !== null && coreBlock >= 0) {
            module._openaxe_unload_ir(ctx.graph, coreBlock)
          }
          reply.ok = true
          break
        }
        // Which block kinds this WASM was built with (issue #313). The core
        // ids are contiguous from 0, so scanning to the highest one the JS
        // side knows about is enough; anything past that is not a kind this
        // build of the app can ask for anyway.
        case 'compiledKinds': {
          const compiled = []
          for (let kind = 0; kind <= message.maxKind; ++kind) {
            if (module._openaxe_block_kind_compiled(kind)) compiled.push(kind)
          }
          reply.compiledKinds = compiled
          reply.ok = true
          break
        }
        case 'meters': {
          const out = {}
          for (const [jsId, coreBlock] of this.blockByJs) {
            out[jsId] = module._openaxe_get_meter(this.graph, coreBlock)
          }
          reply.meters = out
          reply.ok = true
          break
        }
        case 'inputMeters': {
          const out = {}
          for (const [jsId, coreBlock] of this.blockByJs) {
            // typeof-guard: a wasm binary predating the input-meter ABI
            // (see openaxe_get_input_meter) has no such export - report
            // nothing rather than throwing on the audio thread. A rebuild
            // (scripts/build-core-wasm.sh) lights the meters up.
            if (typeof module._openaxe_get_input_meter === 'function') {
              out[jsId] = module._openaxe_get_input_meter(this.graph, coreBlock)
            }
          }
          reply.inputMeters = out
          reply.ok = true
          break
        }
        // Real-time analyser tap (details dialog): enable a block's sample
        // ring, then read its most recent input/output samples. typeof-guarded
        // like inputMeters so an older wasm binary just reports nothing.
        case 'blockTap': {
          const coreBlock = this.blockByJs.get(message.block)
          if (coreBlock !== undefined && typeof module._openaxe_set_block_tap === 'function') {
            module._openaxe_set_block_tap(this.graph, coreBlock, message.enabled ? 1 : 0)
          }
          reply.ok = true
          break
        }
        case 'masterTap': {
          if (typeof module._openaxe_set_master_tap === 'function') {
            module._openaxe_set_master_tap(this.graph, message.enabled ? 1 : 0)
          }
          reply.ok = true
          break
        }
        case 'masterSamples': {
          const count = Math.min(message.count | 0, 4096)
          if (count > 0 && typeof module._openaxe_get_master_samples === 'function') {
            this.tapPtr ??= module._malloc(4096 * 2 * BYTES_PER_FLOAT)
            const got = module._openaxe_get_master_samples(this.graph, this.tapPtr, count)
            if (got === count) {
              reply.samples = {
                out: module.HEAPF32.slice(this.tapPtr >> 2, (this.tapPtr >> 2) + count),
              }
            }
          }
          reply.ok = true
          break
        }
        case 'blockSamples': {
          const coreBlock = this.blockByJs.get(message.block)
          const count = Math.min(message.count | 0, 4096)
          if (
            coreBlock !== undefined &&
            count > 0 &&
            typeof module._openaxe_get_block_samples === 'function'
          ) {
            // One reusable scratch region for both taps (input then output).
            this.tapPtr ??= module._malloc(4096 * 2 * BYTES_PER_FLOAT)
            const inPtr = this.tapPtr
            const outPtr = this.tapPtr + 4096 * BYTES_PER_FLOAT
            const gotIn = module._openaxe_get_block_samples(this.graph, coreBlock, 0, inPtr, count)
            const gotOut = module._openaxe_get_block_samples(
              this.graph,
              coreBlock,
              1,
              outPtr,
              count,
            )
            if (gotIn === count && gotOut === count) {
              reply.samples = {
                in: module.HEAPF32.slice(inPtr >> 2, (inPtr >> 2) + count),
                out: module.HEAPF32.slice(outPtr >> 2, (outPtr >> 2) + count),
              }
            }
          }
          reply.ok = true
          break
        }
        case 'gainReductions': {
          const out = {}
          for (const [jsId, coreBlock] of this.blockByJs) {
            if (typeof module._openaxe_get_gain_reduction === 'function') {
              out[jsId] = module._openaxe_get_gain_reduction(this.graph, coreBlock)
            }
          }
          reply.gainReductions = out
          reply.ok = true
          break
        }
        case 'gateGains': {
          const out = {}
          for (const [jsId, coreBlock] of this.blockByJs) {
            if (typeof module._openaxe_get_gate_gain === 'function') {
              out[jsId] = module._openaxe_get_gate_gain(this.graph, coreBlock)
            }
          }
          reply.gateGains = out
          reply.ok = true
          break
        }
        // ── Gapless staged switching (issue #367) ─────────────────────
        // stageBegin opens a second core graph the TS side builds the next
        // rig into (every message above accepts `stage: true`); stageCommit
        // crossfades it live per openaxe_staged_graph_commit. A stale cached
        // WASM without those symbols reports unsupported so the TS side can
        // fall back to the teardown-and-rebuild path.
        case 'stageBegin': {
          if (typeof module._openaxe_staged_graph_create !== 'function') {
            reply.error = 'staged switching unsupported by this WASM build'
            break
          }
          if (this.staged !== null) module._openaxe_graph_destroy(this.staged)
          this.staged = module._openaxe_staged_graph_create(this.graph)
          this.stagedBlockByJs = new Map()
          this.stagedKindByJs = new Map()
          this.stagedEdgeByJs = new Map()
          module._openaxe_reset(this.staged, sampleRate, FRAMES)
          reply.ok = true
          break
        }
        case 'stageCommit': {
          if (this.staged === null) {
            reply.error = 'no staged graph - call stageBegin first'
            break
          }
          // 1 committed, 0 rejected, -1 busy (a previous switch still
          // fading/draining) - see openaxe_staged_graph_commit.
          const rc = module._openaxe_staged_graph_commit(
            this.graph,
            this.staged,
            message.fadeMs ?? 25,
            message.drainMs ?? 500,
          )
          if (rc === 1) {
            // Adopt the staged id maps: the live graph IS the staged engine
            // now (same js ids, new core ids). The commit consumed the staged
            // handle, so just drop our reference to it.
            this.blockByJs = this.stagedBlockByJs
            this.kindByJs = this.stagedKindByJs
            this.edgeByJs = this.stagedEdgeByJs
            this.meters = new Map([...this.blockByJs.keys()].map((id) => [id, 0]))
            this.staged = null
            this.stagedBlockByJs = new Map()
            this.stagedKindByJs = new Map()
            this.stagedEdgeByJs = new Map()
            reply.ok = true
          } else if (rc === -1) {
            reply.busy = true
            reply.error = 'a previous switch is still fading/draining - retry'
          } else {
            reply.error = 'the core rejected this staged commit'
          }
          break
        }
        case 'stageDiscard': {
          if (this.staged !== null) {
            module._openaxe_graph_destroy(this.staged)
            this.staged = null
            this.stagedBlockByJs = new Map()
            this.stagedKindByJs = new Map()
            this.stagedEdgeByJs = new Map()
          }
          reply.ok = true
          break
        }
        case 'switchActive': {
          reply.active =
            typeof module._openaxe_switch_active === 'function' &&
            module._openaxe_switch_active(this.graph) === 1
          reply.ok = true
          break
        }
        case 'player': {
          this.handlePlayer(module, message, reply)
          break
        }
        case 'dispose': {
          if (this.player) {
            module._openaxe_player_destroy(this.player)
            this.player = null
          }
          module._openaxe_graph_destroy(this.graph)
          if (this.staged !== null) {
            module._openaxe_graph_destroy(this.staged)
            this.staged = null
          }
          this.graph = null
          this.disposed = true
          reply.ok = true
          break
        }
        default:
          reply.error = `unknown message type "${message.type}"`
      }
    } catch (error) {
      reply.error = String(error)
    }
    if (reply) this.port.postMessage(reply)
  }

  /**
   * Backing-track player ops (issue #205), mirroring the desktop bridge's
   * `openAxe.player` handler. Loads arrive in chunks (loadBegin, many
   * loadWrite, loadEnd) so no single message stalls the render thread; the
   * worklet shares one thread with process(), so the Tier-2 calls can never
   * race a render.
   */
  handlePlayer(module, message, reply) {
    const player = this.player
    if (!player) {
      if (reply) reply.error = 'this build has no backing-track player'
      return
    }
    switch (message.op) {
      case 'loadBegin':
        if (
          !module._openaxe_player_load_begin(
            player,
            message.frames | 0,
            message.channels | 0,
            message.sampleRate,
          )
        ) {
          if (reply) reply.error = 'track too long or unsupported format'
          return
        }
        break
      case 'loadWrite': {
        const data = message.data
        const channels = message.channels | 0 || 2
        const ptr = module._malloc(data.length * BYTES_PER_FLOAT)
        try {
          module.HEAPF32.set(data, ptr >> 2)
          module._openaxe_player_load_write(
            player,
            message.offset | 0,
            ptr,
            Math.floor(data.length / channels),
          )
        } finally {
          module._free(ptr)
        }
        break
      }
      case 'loadEnd':
        module._openaxe_player_load_end(player)
        break
      case 'unload':
        module._openaxe_player_unload(player)
        break
      case 'play':
        module._openaxe_player_play(player)
        break
      case 'pause':
        module._openaxe_player_pause(player)
        break
      case 'seek':
        module._openaxe_player_seek(player, message.frame | 0)
        break
      case 'setSpeed':
        module._openaxe_player_set_speed(player, message.value)
        break
      case 'setSemitones':
        module._openaxe_player_set_semitones(player, message.value)
        break
      case 'setVolume':
        module._openaxe_player_set_volume(player, message.value)
        break
      case 'setLoop':
        module._openaxe_player_set_loop(
          player,
          message.start | 0,
          message.end | 0,
          message.enabled ? 1 : 0,
        )
        break
      case 'setCountIn':
        if (typeof module._openaxe_player_set_count_in === 'function') {
          module._openaxe_player_set_count_in(
            player,
            message.clicks | 0,
            message.interval,
            message.accent | 0 || 4,
          )
        }
        break
      case 'status':
        break
      default:
        if (reply) reply.error = `unknown player op "${message.op}"`
        return
    }
    if (reply) {
      reply.ok = true
      reply.player = {
        position: module._openaxe_player_position(player),
        length: module._openaxe_player_length(player),
        sampleRate: module._openaxe_player_source_rate(player),
        playing: module._openaxe_player_is_playing(player) === 1,
        meter: module._openaxe_player_get_meter(player),
        counting:
          typeof module._openaxe_player_is_counting === 'function' &&
          module._openaxe_player_is_counting(player) === 1,
      }
    }
  }

  /**
   * Copy already-UTF-8-encoded .nam JSON into WASM memory, NUL-terminate it, and
   * hand it to the core. The main thread does the encoding (see RigWorkletNode):
   * AudioWorkletGlobalScope has no TextEncoder, and this keeps that pass off the
   * audio thread.
   */
  loadModelJson(module, graph, coreBlock, bytes) {
    const ptr = module._malloc(bytes.length + 1)
    try {
      module.HEAPU8.set(bytes, ptr)
      module.HEAPU8[ptr + bytes.length] = 0
      // 0 is OPENAXE_LOAD_OK.
      return module._openaxe_load_nam_model_json(graph, coreBlock, ptr) === 0
    } finally {
      module._free(ptr)
    }
  }

  /** Read a loaded capture's metadata out of the core (see NamModelInfo). */
  readModelInfo(module, graph, coreBlock) {
    const doubles = module._malloc(4 * 8)
    const ints = module._malloc(5 * 4)
    try {
      const ok = module._openaxe_block_model_info(
        graph,
        coreBlock,
        doubles,
        ints,
        doubles + 8,
        ints + 4,
        doubles + 16,
        ints + 8,
        doubles + 24,
        ints + 12,
        ints + 16,
      )
      if (!ok) return null
      const d = doubles >> 3
      const i = ints >> 2
      const count = module.HEAP32[i + 4]
      const info = {
        sampleRate: module.HEAPF64[d],
        hasLoudness: module.HEAP32[i] === 1,
        loudnessDb: module.HEAPF64[d + 1],
        hasInputLevel: module.HEAP32[i + 1] === 1,
        inputLevelDbu: module.HEAPF64[d + 2],
        hasOutputLevel: module.HEAP32[i + 2] === 1,
        outputLevelDbu: module.HEAPF64[d + 3],
        slimmable: module.HEAP32[i + 3] === 1,
        slimmableBreakpoints: [],
      }
      if (info.slimmable && count > 0) {
        const values = module._malloc(count * 8)
        try {
          const written = module._openaxe_block_model_slim_breakpoints(
            graph,
            coreBlock,
            values,
            count,
          )
          const base = values >> 3
          for (let n = 0; n < written; n++) {
            info.slimmableBreakpoints.push(module.HEAPF64[base + n])
          }
        } finally {
          module._free(values)
        }
      }
      return info
    } finally {
      module._free(doubles)
      module._free(ints)
    }
  }

  process(inputs, outputs) {
    if (!this.module || this.disposed) return !this.disposed
    const module = this.module

    const input = inputs[0] ?? []
    module.HEAPF32.set(input[0] ?? this.silence, this.inL >> 2)
    module.HEAPF32.set(input[1] ?? input[0] ?? this.silence, this.inR >> 2)
    module._openaxe_process(this.graph, this.inPtrs, 2, this.outPtrs, 2, FRAMES)
    if (this.player) {
      try {
        module._openaxe_player_render(this.player, this.outPtrs, 2, FRAMES)
      } catch (error) {
        console.error('[rig] backing-track player render failed:', error)
        this.player = null
      }
    }

    const output = outputs[0] ?? []
    output[0]?.set(module.HEAPF32.subarray(this.outL >> 2, (this.outL >> 2) + FRAMES))
    output[1]?.set(module.HEAPF32.subarray(this.outR >> 2, (this.outR >> 2) + FRAMES))
    return true
  }
}

registerProcessor('nam-studio-rig-processor', OpenAxeRigProcessor)
