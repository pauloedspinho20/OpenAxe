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
  wetLevel: 8,
  duck: 9,
}
const REVERB_ALGORITHM = {
  hall: 0,
  room: 1,
  plate: 2,
  'early-reflections': 3,
  spring: 4,
}

const BYTES_PER_FLOAT = 4
// Audio-interface channels the hardware input/output carry (issue #566);
// matches RigWorkletNode.HARDWARE_CHANNELS and the core's 16-channel cap.
const HW_CHANNELS = 16
// Longest synth MIDI message forwarded (#593): channel messages are 3 bytes;
// the main thread never forwards SysEx.
const MIDI_BYTES = 16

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
      // Synth MIDI (#593): one message at a time, copied into this buffer.
      this.midiBytes = module._malloc(MIDI_BYTES)
      // Out-params of openaxe_get_synth_block_tracking (#595): hz, confidence, gate.
      this.trackingPtr = module._malloc(12)
      module.HEAPU32.set([this.inL, this.inR], this.inPtrs >> 2)
      module.HEAPU32.set([this.outL, this.outR], this.outPtrs >> 2)
      // Audio-interface channels for hardware Send/Return relays (issue #566).
      this.hwIn = []
      this.hwOut = []
      this.hwInPtrs = module._malloc(HW_CHANNELS * 4)
      this.hwOutPtrs = module._malloc(HW_CHANNELS * 4)
      for (let c = 0; c < HW_CHANNELS; c++) {
        this.hwIn.push(module._malloc(FRAMES * BYTES_PER_FLOAT))
        this.hwOut.push(module._malloc(FRAMES * BYTES_PER_FLOAT))
      }
      module.HEAPU32.set(this.hwIn, this.hwInPtrs >> 2)
      module.HEAPU32.set(this.hwOut, this.hwOutPtrs >> 2)
      this.hasProcessIo = typeof module._openaxe_process_io === 'function'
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

      // Built-in C++20 SoundFont2 tab synth (OpenAxeMidiSynth): renders alongside
      // the backing player on the same audio thread.
      this.synth = null
      if (typeof module._openaxe_synth_create === 'function') {
        try {
          this.synth = module._openaxe_synth_create()
          module._openaxe_synth_reset(this.synth, sampleRate, FRAMES)
        } catch (error) {
          this.synth = null
          console.error('[rig] midi synth unavailable:', error)
        }
      }

      // Core Metronome & Global Mixer (issues #700, #697, #701 M1/M2).
      this.metronome = null
      this.globalMixer = null
      if (
        typeof module._openaxe_metronome_create === 'function' &&
        typeof module._openaxe_global_mixer_create === 'function'
      ) {
        try {
          this.metronome = module._openaxe_metronome_create()
          module._openaxe_metronome_reset(this.metronome, sampleRate)
          this.globalMixer = module._openaxe_global_mixer_create()
          module._openaxe_global_mixer_reset(this.globalMixer, sampleRate)
          if (typeof module._openaxe_set_rail_aux_hw_bypass === 'function') {
            module._openaxe_set_rail_aux_hw_bypass(this.graph, 1)
          }
          this.metL = module._malloc(FRAMES * BYTES_PER_FLOAT)
          this.metR = module._malloc(FRAMES * BYTES_PER_FLOAT)
          this.plrL = module._malloc(FRAMES * BYTES_PER_FLOAT)
          this.plrR = module._malloc(FRAMES * BYTES_PER_FLOAT)
          this.tabL = module._malloc(FRAMES * BYTES_PER_FLOAT)
          this.tabR = module._malloc(FRAMES * BYTES_PER_FLOAT)
          this.plrPtrs = module._malloc(8)
          this.tabPtrs = module._malloc(8)
          module.HEAPU32.set([this.plrL, this.plrR], this.plrPtrs >> 2)
          module.HEAPU32.set([this.tabL, this.tabR], this.tabPtrs >> 2)

          this.railPorts = 4
          this.rigPortL = []
          this.rigPortR = []
          this.mixOutL = []
          this.mixOutR = []
          this.rigPortLPtrs = module._malloc(this.railPorts * 4)
          this.rigPortRPtrs = module._malloc(this.railPorts * 4)
          this.mixOutLPtrs = module._malloc(this.railPorts * 4)
          this.mixOutRPtrs = module._malloc(this.railPorts * 4)
          for (let p = 0; p < this.railPorts; p++) {
            this.rigPortL.push(module._malloc(FRAMES * BYTES_PER_FLOAT))
            this.rigPortR.push(module._malloc(FRAMES * BYTES_PER_FLOAT))
            this.mixOutL.push(module._malloc(FRAMES * BYTES_PER_FLOAT))
            this.mixOutR.push(module._malloc(FRAMES * BYTES_PER_FLOAT))
          }
          module.HEAPU32.set(this.rigPortL, this.rigPortLPtrs >> 2)
          module.HEAPU32.set(this.rigPortR, this.rigPortRPtrs >> 2)
          module.HEAPU32.set(this.mixOutL, this.mixOutLPtrs >> 2)
          module.HEAPU32.set(this.mixOutR, this.mixOutRPtrs >> 2)
        } catch (error) {
          this.metronome = null
          this.globalMixer = null
          console.error('[rig] global mixer / metronome unavailable:', error)
        }
      }

      // Studio Session multi-track engine (Epic #701).
      this.session = null
      if (typeof module._openaxe_session_create === 'function') {
        try {
          this.session = module._openaxe_session_create()
          module._openaxe_session_reset(this.session, sampleRate, FRAMES)
          this.sessL = module._malloc(FRAMES * BYTES_PER_FLOAT)
          this.sessR = module._malloc(FRAMES * BYTES_PER_FLOAT)
        } catch (error) {
          this.session = null
          console.error('[rig] studio session unavailable:', error)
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
            // predelay/spin/wander/earlySend/dryLevel/wetLevel/duck) are per-algorithm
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
        case 'setRelayLink': {
          // Send/Return relay link (issue #566): a Send's bus number, or the
          // bus a Return reads (0 = unlinked). The core refuses a bus another
          // Send owns; the store never asks for one.
          const ctx = this.graphContext(message, reply)
          if (!ctx) break
          const coreBlock = this.toCoreBlock(message.block, ctx.blocks)
          let ok = false
          if (coreBlock !== null && coreBlock >= 0) {
            ok = module._openaxe_set_relay_link(ctx.graph, coreBlock, message.link | 0) === 1
          }
          if (reply) reply.ok = ok
          break
        }
        case 'setRelayHardware': {
          // A relay's audio-interface channel (issue #566): 0 = none, 1..16 a
          // mono channel, 100 + N the pair N/N+1. process() hands the
          // interface's channels to the core through openaxe_process_io.
          const ctx = this.graphContext(message, reply)
          if (!ctx) break
          const coreBlock = this.toCoreBlock(message.block, ctx.blocks)
          let ok = false
          if (
            coreBlock !== null &&
            coreBlock >= 0 &&
            typeof module._openaxe_set_relay_hardware === 'function'
          ) {
            ok = module._openaxe_set_relay_hardware(ctx.graph, coreBlock, message.code | 0) === 1
          }
          if (reply) reply.ok = ok
          break
        }
        case 'setRelayMuted': {
          // Mute a relay's output (issue #566); its IN meter keeps reading.
          const ctx = this.graphContext(message, reply)
          if (!ctx) break
          const coreBlock = this.toCoreBlock(message.block, ctx.blocks)
          let ok = false
          if (
            coreBlock !== null &&
            coreBlock >= 0 &&
            typeof module._openaxe_set_relay_muted === 'function'
          ) {
            ok = module._openaxe_set_relay_muted(ctx.graph, coreBlock, message.muted ? 1 : 0) === 1
          }
          if (reply) reply.ok = ok
          break
        }
        case 'setRelayCompensation': {
          // Delay compensation (issue #566): a hardware Return's latency in ms.
          const ctx = this.graphContext(message, reply)
          if (!ctx) break
          const coreBlock = this.toCoreBlock(message.block, ctx.blocks)
          let ok = false
          if (
            coreBlock !== null &&
            coreBlock >= 0 &&
            typeof module._openaxe_set_relay_compensation === 'function'
          ) {
            ok =
              module._openaxe_set_relay_compensation(ctx.graph, coreBlock, +message.ms || 0) === 1
          }
          if (reply) reply.ok = ok
          break
        }
        case 'relayPingStart': {
          // Hardware latency ping (issue #566): probe out of `out`, record `in`.
          const ok =
            typeof module._openaxe_relay_ping_start === 'function' &&
            module._openaxe_relay_ping_start(this.graph, message.out | 0, message.in | 0) === 1
          if (reply) reply.ok = ok
          break
        }
        case 'relayPingPoll': {
          if (typeof module._openaxe_relay_ping_poll !== 'function') {
            if (reply) reply.ping = { state: 3, latencySamples: 0, latencyMs: 0, correlation: 0 }
            break
          }
          // The first poll after the recording runs the analysis (a few ms of
          // FFT work on this thread, while the ping keeps the interface quiet).
          const scratch = module._malloc(16)
          try {
            const state = module._openaxe_relay_ping_poll(
              this.graph,
              scratch,
              scratch + 8,
              scratch + 4,
            )
            if (reply) {
              reply.ping = {
                state,
                latencySamples: module.HEAP32[scratch >> 2],
                latencyMs: module.HEAPF64[(scratch + 8) >> 3],
                correlation: module.HEAPF32[(scratch + 4) >> 2],
              }
            }
          } finally {
            module._free(scratch)
          }
          if (reply) reply.ok = true
          break
        }
        case 'synthTracking': {
          // What a synth block's pitch tracker hears (#595), for the panel's
          // readout. Live graph only: a staged rig isn't playing yet.
          if (!reply) break
          const coreBlock = this.blockByJs.get(message.block)
          const p = this.trackingPtr
          if (
            coreBlock !== undefined &&
            module._openaxe_get_synth_block_tracking(this.graph, coreBlock, p, p + 4, p + 8)
          ) {
            reply.synthTracking = {
              hz: module.HEAPF32[p >> 2],
              confidence: module.HEAPF32[(p + 4) >> 2],
              gate: module.HEAP32[(p + 8) >> 2] !== 0,
            }
            reply.ok = true
          } else {
            reply.error = 'not a synth block'
          }
          break
        }
        case 'setSynthConfig': {
          // A synth block's config field (#592), as OpenAxeSynthConfigField.
          const ctx = this.graphContext(message, reply)
          if (!ctx) break
          const coreBlock = this.toCoreBlock(message.block, ctx.blocks)
          if (coreBlock !== null && coreBlock >= 0) {
            module._openaxe_set_synth_block_config(
              ctx.graph,
              coreBlock,
              message.field | 0,
              message.value | 0,
            )
          }
          if (reply) reply.ok = true
          break
        }
        case 'synthMidi': {
          // The note path into synth blocks (#593). `offset` is frames from
          // the start of the next render quantum (main thread computed it
          // from the message's age - see src/midi/synthMidi.ts); the core
          // carries one past the quantum into later ones. A stale WASM
          // without the export just drops notes.
          if (typeof module._openaxe_synth_block_midi !== 'function') break
          const bytes = message.bytes
          if (!Array.isArray(bytes) || bytes.length === 0) break
          const size = Math.min(bytes.length, MIDI_BYTES)
          module.HEAPU8.set(bytes.slice(0, size), this.midiBytes)
          module._openaxe_synth_block_midi(this.graph, this.midiBytes, size, message.offset | 0)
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
        case 'setRailInputConfig':
          if (typeof module._openaxe_set_rail_input_config === 'function') {
            module._openaxe_set_rail_input_config(
              this.graph,
              message.port | 0,
              message.hwCode | 0,
              +message.trim,
              message.muted ? 1 : 0,
            )
          }
          if (reply) reply.ok = true
          break
        case 'setRailOutputConfig':
          if (typeof module._openaxe_set_rail_output_config === 'function') {
            module._openaxe_set_rail_output_config(
              this.graph,
              message.port | 0,
              message.hwCode | 0,
              +message.level,
              message.muted ? 1 : 0,
            )
          }
          if (reply) reply.ok = true
          break
        case 'metronome': {
          if (!this.metronome) {
            if (reply) reply.ok = false
            break
          }
          switch (message.op) {
            case 'setEnabled':
              module._openaxe_metronome_set_enabled(this.metronome, message.enabled ? 1 : 0)
              if (reply) reply.ok = true
              break
            case 'setBpm':
              module._openaxe_metronome_set_bpm(this.metronome, +message.bpm || 120)
              if (reply) reply.ok = true
              break
            case 'setTimeSignature':
              module._openaxe_metronome_set_time_signature(
                this.metronome,
                message.numerator | 0,
                message.denominator | 0,
              )
              if (reply) reply.ok = true
              break
            case 'setVolume':
              module._openaxe_metronome_set_volume(this.metronome, +message.volume)
              if (reply) reply.ok = true
              break
            case 'status':
              if (reply) {
                reply.ok = true
                reply.enabled = module._openaxe_metronome_is_enabled(this.metronome) !== 0
                reply.meter = module._openaxe_metronome_get_meter(this.metronome)
              }
              break
            default:
              if (reply) reply.ok = false
          }
          break
        }
        case 'studio': {
          if (!this.session) {
            if (reply) reply.ok = false
            break
          }
          switch (message.op) {
            case 'play':
              module._openaxe_session_play(this.session)
              if (reply) reply.ok = true
              break
            case 'pause':
              module._openaxe_session_pause(this.session)
              if (reply) reply.ok = true
              break
            case 'stop':
              module._openaxe_session_stop(this.session)
              if (reply) reply.ok = true
              break
            case 'setRecording':
              module._openaxe_session_set_recording(this.session, message.recording ? 1 : 0)
              if (reply) reply.ok = true
              break
            case 'seek':
              module._openaxe_session_seek(
                this.session,
                BigInt(Math.max(0, Math.floor(message.frame || 0))),
              )
              if (reply) reply.ok = true
              break
            case 'setBpm':
              module._openaxe_session_set_bpm(this.session, +message.bpm || 120)
              if (reply) reply.ok = true
              break
            case 'setTimeSignature':
              module._openaxe_session_set_time_signature(
                this.session,
                message.numerator | 0,
                message.denominator | 0,
              )
              if (reply) reply.ok = true
              break
            case 'setLoop':
              module._openaxe_session_set_loop(
                this.session,
                BigInt(Math.max(0, Math.floor(message.startFrame || 0))),
                BigInt(Math.max(0, Math.floor(message.endFrame || 0))),
                message.enabled ? 1 : 0,
              )
              if (reply) reply.ok = true
              break
            case 'status':
              if (reply) {
                reply.ok = true
                reply.playing = module._openaxe_session_is_playing(this.session) !== 0
                reply.recording = module._openaxe_session_is_recording(this.session) !== 0
                reply.position = Number(module._openaxe_session_position(this.session))
              }
              break
            case 'addTrack': {
              const trackId = module._openaxe_session_add_track(this.session, message.kind | 0)
              if (reply) {
                reply.ok = trackId > 0
                reply.trackId = trackId
              }
              break
            }
            case 'removeTrack':
              module._openaxe_session_remove_track(this.session, message.trackId | 0)
              if (reply) reply.ok = true
              break
            case 'clearTracks':
              module._openaxe_session_clear_tracks(this.session)
              if (reply) reply.ok = true
              break
            case 'setTrackParams': {
              const tid = message.trackId | 0
              if (typeof message.volume === 'number') {
                module._openaxe_session_set_track_volume(this.session, tid, message.volume)
              }
              if (typeof message.pan === 'number') {
                module._openaxe_session_set_track_pan(this.session, tid, message.pan)
              }
              if (typeof message.mute === 'boolean') {
                module._openaxe_session_set_track_mute(this.session, tid, message.mute ? 1 : 0)
              }
              if (typeof message.solo === 'boolean') {
                module._openaxe_session_set_track_solo(this.session, tid, message.solo ? 1 : 0)
              }
              if (typeof message.armed === 'boolean') {
                module._openaxe_session_set_track_armed(this.session, tid, message.armed ? 1 : 0)
              }
              if (typeof message.midiTarget === 'number') {
                module._openaxe_session_set_track_midi_target(
                  this.session,
                  tid,
                  message.midiTarget | 0,
                )
              }
              if (reply) reply.ok = true
              break
            }
            case 'drainRecorded': {
              const max = Math.min(16384, Math.max(128, message.maxFrames | 0))
              const ptrL = module._malloc(max * BYTES_PER_FLOAT)
              const ptrR = module._malloc(max * BYTES_PER_FLOAT)
              try {
                const count = module._openaxe_session_drain_recorded(this.session, ptrL, ptrR, max)
                const left = new Float32Array(count)
                const right = new Float32Array(count)
                if (count > 0) {
                  left.set(module.HEAPF32.subarray(ptrL >> 2, (ptrL >> 2) + count))
                  right.set(module.HEAPF32.subarray(ptrR >> 2, (ptrR >> 2) + count))
                }
                if (reply) {
                  reply.ok = true
                  reply.frames = count
                  reply.left = left
                  reply.right = right
                }
              } finally {
                module._free(ptrL)
                module._free(ptrR)
              }
              break
            }
            case 'putClip': {
              const leftArr = message.left instanceof Float32Array ? message.left : null
              const rightArr = message.right instanceof Float32Array ? message.right : leftArr
              const n = leftArr ? leftArr.length : 0
              if (!leftArr || n <= 0) {
                if (reply) reply.ok = false
                break
              }
              const ptrL = module._malloc(n * BYTES_PER_FLOAT)
              const ptrR = module._malloc(n * BYTES_PER_FLOAT)
              try {
                module.HEAPF32.set(leftArr, ptrL >> 2)
                module.HEAPF32.set(rightArr, ptrR >> 2)
                const ok =
                  module._openaxe_session_put_clip(
                    this.session,
                    message.clipId | 0,
                    ptrL,
                    ptrR,
                    n,
                    +message.sampleRate || sampleRate,
                  ) === 1
                if (reply) reply.ok = ok
              } finally {
                module._free(ptrL)
                module._free(ptrR)
              }
              break
            }
            case 'removeClip':
              module._openaxe_session_remove_clip(this.session, message.clipId | 0)
              if (reply) reply.ok = true
              break
            case 'setTrackClips': {
              const clips = Array.isArray(message.clips) ? message.clips : []
              const stride = 48
              const ptr = clips.length > 0 ? module._malloc(clips.length * stride) : 0
              try {
                const dv = new DataView(module.HEAPU8.buffer)
                for (let i = 0; i < clips.length; i++) {
                  const c = clips[i]
                  const off = ptr + i * stride
                  dv.setInt32(off + 0, c.placementId | 0, true)
                  dv.setInt32(off + 4, c.clipId | 0, true)
                  dv.setBigInt64(off + 8, BigInt(Math.max(0, Math.floor(c.startFrame || 0))), true)
                  dv.setBigInt64(
                    off + 16,
                    BigInt(Math.max(0, Math.floor(c.offsetFrame || 0))),
                    true,
                  )
                  dv.setBigInt64(
                    off + 24,
                    BigInt(Math.max(0, Math.floor(c.lengthFrames || 0))),
                    true,
                  )
                  dv.setFloat32(off + 32, typeof c.gain === 'number' ? c.gain : 1, true)
                  dv.setInt32(off + 36, c.fadeInFrames | 0, true)
                  dv.setInt32(off + 40, c.fadeOutFrames | 0, true)
                  dv.setInt32(off + 44, c.muted ? 1 : 0, true)
                }
                module._openaxe_session_set_track_clips(
                  this.session,
                  message.trackId | 0,
                  ptr,
                  clips.length,
                )
                if (reply) reply.ok = true
              } finally {
                if (ptr) module._free(ptr)
              }
              break
            }
            case 'setTrackMidiNotes': {
              const notes = Array.isArray(message.notes) ? message.notes : []
              const stride = 32
              const ptr = notes.length > 0 ? module._malloc(notes.length * stride) : 0
              try {
                const dv = new DataView(module.HEAPU8.buffer)
                for (let i = 0; i < notes.length; i++) {
                  const n = notes[i]
                  const off = ptr + i * stride
                  dv.setBigInt64(off + 0, BigInt(Math.max(0, Math.floor(n.startFrame || 0))), true)
                  dv.setBigInt64(
                    off + 8,
                    BigInt(Math.max(1, Math.floor(n.durationFrames || 1))),
                    true,
                  )
                  dv.setInt32(off + 16, n.pitch | 0, true)
                  dv.setInt32(off + 20, n.velocity | 0, true)
                  dv.setInt32(off + 24, n.channel | 0, true)
                }
                module._openaxe_session_set_track_midi_notes(
                  this.session,
                  message.trackId | 0,
                  ptr,
                  notes.length,
                )
                if (reply) reply.ok = true
              } finally {
                if (ptr) module._free(ptr)
              }
              break
            }
            case 'loadTrackRigState': {
              const jsonStr = typeof message.json === 'string' ? message.json : ''
              const encoded = new TextEncoder().encode(jsonStr + '\0')
              const ptr = module._malloc(encoded.length)
              try {
                module.HEAPU8.set(encoded, ptr)
                const ok =
                  module._openaxe_session_track_load_rig_state(
                    this.session,
                    message.trackId | 0,
                    ptr,
                  ) === 1
                if (reply) reply.ok = ok
              } finally {
                module._free(ptr)
              }
              break
            }
            case 'setTrackFrozen':
              module._openaxe_session_set_track_frozen(
                this.session,
                message.trackId | 0,
                message.frozen ? 1 : 0,
                message.frozenClipId | 0,
              )
              if (reply) reply.ok = true
              break
            case 'freezeTrack': {
              const numFrames = Math.min(48000 * 120, Math.max(256, message.numFrames | 0))
              const ptrL = module._malloc(numFrames * BYTES_PER_FLOAT)
              const ptrR = module._malloc(numFrames * BYTES_PER_FLOAT)
              try {
                const rendered = module._openaxe_session_render_offline(
                  this.session,
                  BigInt(Math.max(0, Math.floor(message.startFrame || 0))),
                  numFrames,
                  message.trackId | 0,
                  0,
                  ptrL,
                  ptrR,
                )
                const ok =
                  rendered > 0 &&
                  module._openaxe_session_put_clip(
                    this.session,
                    message.frozenClipId | 0,
                    ptrL,
                    ptrR,
                    rendered,
                    sampleRate,
                  ) === 1
                if (ok) {
                  module._openaxe_session_set_track_frozen(
                    this.session,
                    message.trackId | 0,
                    1,
                    message.frozenClipId | 0,
                  )
                }
                if (reply) reply.ok = ok
              } finally {
                module._free(ptrL)
                module._free(ptrR)
              }
              break
            }
            case 'drainMidiOut': {
              const maxEv = 64
              const ptr = module._malloc(maxEv * 3)
              try {
                const count = module._openaxe_session_drain_midi_out(this.session, ptr, maxEv)
                const events = []
                for (let i = 0; i < count; i++) {
                  events.push([
                    module.HEAPU8[ptr + i * 3],
                    module.HEAPU8[ptr + i * 3 + 1],
                    module.HEAPU8[ptr + i * 3 + 2],
                  ])
                }
                if (reply) {
                  reply.ok = true
                  reply.events = events
                }
              } finally {
                module._free(ptr)
              }
              break
            }
            default:
              if (reply) reply.ok = false
          }
          break
        }
        case 'globalMixer': {
          if (!this.globalMixer) {
            if (reply) reply.ok = false
            break
          }
          switch (message.op) {
            case 'setChannelLevel':
              module._openaxe_global_mixer_set_channel_level(
                this.globalMixer,
                message.channel | 0,
                +message.level,
              )
              if (reply) reply.ok = true
              break
            case 'setChannelPan':
              module._openaxe_global_mixer_set_channel_pan(
                this.globalMixer,
                message.channel | 0,
                +message.pan,
              )
              if (reply) reply.ok = true
              break
            case 'setChannelMute':
              module._openaxe_global_mixer_set_channel_mute(
                this.globalMixer,
                message.channel | 0,
                message.muted ? 1 : 0,
              )
              if (reply) reply.ok = true
              break
            case 'setChannelSolo':
              module._openaxe_global_mixer_set_channel_solo(
                this.globalMixer,
                message.channel | 0,
                message.solo ? 1 : 0,
              )
              if (reply) reply.ok = true
              break
            case 'setChannelOutputPort':
              module._openaxe_global_mixer_set_channel_output_port(
                this.globalMixer,
                message.channel | 0,
                message.port | 0,
              )
              if (reply) reply.ok = true
              break
            case 'setMasterLevel':
              module._openaxe_global_mixer_set_master_level(this.globalMixer, +message.level)
              if (reply) reply.ok = true
              break
            case 'setMasterMute':
              module._openaxe_global_mixer_set_master_mute(this.globalMixer, message.muted ? 1 : 0)
              if (reply) reply.ok = true
              break
            case 'reset':
              module._openaxe_global_mixer_reset_params(this.globalMixer)
              if (reply) reply.ok = true
              break
            case 'meters':
              if (reply) {
                reply.ok = true
                reply.channels = [
                  module._openaxe_global_mixer_get_channel_meter(this.globalMixer, 0),
                  module._openaxe_global_mixer_get_channel_meter(this.globalMixer, 1),
                  module._openaxe_global_mixer_get_channel_meter(this.globalMixer, 2),
                  module._openaxe_global_mixer_get_channel_meter(this.globalMixer, 3),
                ]
                reply.master = module._openaxe_global_mixer_get_master_meter(this.globalMixer)
              }
              break
            default:
              if (reply) reply.ok = false
          }
          break
        }
        case 'studio': {
          if (!this.session) {
            if (reply) reply.ok = false
            break
          }
          switch (message.op) {
            case 'play':
              module._openaxe_session_play(this.session)
              if (reply) reply.ok = true
              break
            case 'pause':
              module._openaxe_session_pause(this.session)
              if (reply) reply.ok = true
              break
            case 'stop':
              module._openaxe_session_stop(this.session)
              if (reply) reply.ok = true
              break
            case 'setRecording':
              module._openaxe_session_set_recording(this.session, message.recording ? 1 : 0)
              if (reply) reply.ok = true
              break
            case 'seek':
              module._openaxe_session_seek(
                this.session,
                BigInt(Math.max(0, Math.floor(message.frame || 0))),
              )
              if (reply) reply.ok = true
              break
            case 'setBpm':
              module._openaxe_session_set_bpm(this.session, +message.bpm || 120)
              if (reply) reply.ok = true
              break
            case 'setTimeSignature':
              module._openaxe_session_set_time_signature(
                this.session,
                message.numerator | 0,
                message.denominator | 0,
              )
              if (reply) reply.ok = true
              break
            case 'setLoop':
              module._openaxe_session_set_loop(
                this.session,
                BigInt(Math.max(0, Math.floor(message.startFrame || 0))),
                BigInt(Math.max(0, Math.floor(message.endFrame || 0))),
                message.enabled ? 1 : 0,
              )
              if (reply) reply.ok = true
              break
            case 'status':
              if (reply) {
                reply.ok = true
                reply.playing = module._openaxe_session_is_playing(this.session) !== 0
                reply.recording = module._openaxe_session_is_recording(this.session) !== 0
                reply.position = Number(module._openaxe_session_position(this.session))
              }
              break
            case 'addTrack': {
              const trackId = module._openaxe_session_add_track(this.session, message.kind | 0)
              if (reply) {
                reply.ok = trackId > 0
                reply.trackId = trackId
              }
              break
            }
            case 'removeTrack':
              module._openaxe_session_remove_track(this.session, message.trackId | 0)
              if (reply) reply.ok = true
              break
            case 'clearTracks':
              module._openaxe_session_clear_tracks(this.session)
              if (reply) reply.ok = true
              break
            case 'setTrackParams': {
              const tid = message.trackId | 0
              if (typeof message.volume === 'number') {
                module._openaxe_session_set_track_volume(this.session, tid, message.volume)
              }
              if (typeof message.pan === 'number') {
                module._openaxe_session_set_track_pan(this.session, tid, message.pan)
              }
              if (typeof message.mute === 'boolean') {
                module._openaxe_session_set_track_mute(this.session, tid, message.mute ? 1 : 0)
              }
              if (typeof message.solo === 'boolean') {
                module._openaxe_session_set_track_solo(this.session, tid, message.solo ? 1 : 0)
              }
              if (typeof message.armed === 'boolean') {
                module._openaxe_session_set_track_armed(this.session, tid, message.armed ? 1 : 0)
              }
              if (typeof message.midiTarget === 'number') {
                module._openaxe_session_set_track_midi_target(
                  this.session,
                  tid,
                  message.midiTarget | 0,
                )
              }
              if (reply) reply.ok = true
              break
            }
            case 'drainRecorded': {
              const max = Math.min(16384, Math.max(128, message.maxFrames | 0))
              const ptrL = module._malloc(max * BYTES_PER_FLOAT)
              const ptrR = module._malloc(max * BYTES_PER_FLOAT)
              try {
                const count = module._openaxe_session_drain_recorded(this.session, ptrL, ptrR, max)
                const left = new Float32Array(count)
                const right = new Float32Array(count)
                if (count > 0) {
                  left.set(module.HEAPF32.subarray(ptrL >> 2, (ptrL >> 2) + count))
                  right.set(module.HEAPF32.subarray(ptrR >> 2, (ptrR >> 2) + count))
                }
                if (reply) {
                  reply.ok = true
                  reply.frames = count
                  reply.left = left
                  reply.right = right
                }
              } finally {
                module._free(ptrL)
                module._free(ptrR)
              }
              break
            }
            case 'putClip': {
              const leftArr = message.left instanceof Float32Array ? message.left : null
              const rightArr = message.right instanceof Float32Array ? message.right : leftArr
              const n = leftArr ? leftArr.length : 0
              if (!leftArr || n <= 0) {
                if (reply) reply.ok = false
                break
              }
              const ptrL = module._malloc(n * BYTES_PER_FLOAT)
              const ptrR = module._malloc(n * BYTES_PER_FLOAT)
              try {
                module.HEAPF32.set(leftArr, ptrL >> 2)
                module.HEAPF32.set(rightArr, ptrR >> 2)
                const ok =
                  module._openaxe_session_put_clip(
                    this.session,
                    message.clipId | 0,
                    ptrL,
                    ptrR,
                    n,
                    +message.sampleRate || sampleRate,
                  ) === 1
                if (reply) reply.ok = ok
              } finally {
                module._free(ptrL)
                module._free(ptrR)
              }
              break
            }
            case 'removeClip':
              module._openaxe_session_remove_clip(this.session, message.clipId | 0)
              if (reply) reply.ok = true
              break
            case 'setTrackClips': {
              const clips = Array.isArray(message.clips) ? message.clips : []
              const stride = 48
              const ptr = clips.length > 0 ? module._malloc(clips.length * stride) : 0
              try {
                const dv = new DataView(module.HEAPU8.buffer)
                for (let i = 0; i < clips.length; i++) {
                  const c = clips[i]
                  const off = ptr + i * stride
                  dv.setInt32(off + 0, c.placementId | 0, true)
                  dv.setInt32(off + 4, c.clipId | 0, true)
                  dv.setBigInt64(off + 8, BigInt(Math.max(0, Math.floor(c.startFrame || 0))), true)
                  dv.setBigInt64(
                    off + 16,
                    BigInt(Math.max(0, Math.floor(c.offsetFrame || 0))),
                    true,
                  )
                  dv.setBigInt64(
                    off + 24,
                    BigInt(Math.max(0, Math.floor(c.lengthFrames || 0))),
                    true,
                  )
                  dv.setFloat32(off + 32, typeof c.gain === 'number' ? c.gain : 1, true)
                  dv.setInt32(off + 36, c.fadeInFrames | 0, true)
                  dv.setInt32(off + 40, c.fadeOutFrames | 0, true)
                  dv.setInt32(off + 44, c.muted ? 1 : 0, true)
                }
                module._openaxe_session_set_track_clips(
                  this.session,
                  message.trackId | 0,
                  ptr,
                  clips.length,
                )
                if (reply) reply.ok = true
              } finally {
                if (ptr) module._free(ptr)
              }
              break
            }
            case 'setTrackMidiNotes': {
              const notes = Array.isArray(message.notes) ? message.notes : []
              const stride = 32
              const ptr = notes.length > 0 ? module._malloc(notes.length * stride) : 0
              try {
                const dv = new DataView(module.HEAPU8.buffer)
                for (let i = 0; i < notes.length; i++) {
                  const n = notes[i]
                  const off = ptr + i * stride
                  dv.setBigInt64(off + 0, BigInt(Math.max(0, Math.floor(n.startFrame || 0))), true)
                  dv.setBigInt64(
                    off + 8,
                    BigInt(Math.max(1, Math.floor(n.durationFrames || 1))),
                    true,
                  )
                  dv.setInt32(off + 16, n.pitch | 0, true)
                  dv.setInt32(off + 20, n.velocity | 0, true)
                  dv.setInt32(off + 24, n.channel | 0, true)
                }
                module._openaxe_session_set_track_midi_notes(
                  this.session,
                  message.trackId | 0,
                  ptr,
                  notes.length,
                )
                if (reply) reply.ok = true
              } finally {
                if (ptr) module._free(ptr)
              }
              break
            }
            case 'loadTrackRigState': {
              const jsonStr = typeof message.json === 'string' ? message.json : ''
              const encoded = new TextEncoder().encode(jsonStr + '\0')
              const ptr = module._malloc(encoded.length)
              try {
                module.HEAPU8.set(encoded, ptr)
                const ok =
                  module._openaxe_session_track_load_rig_state(
                    this.session,
                    message.trackId | 0,
                    ptr,
                  ) === 1
                if (reply) reply.ok = ok
              } finally {
                module._free(ptr)
              }
              break
            }
            case 'setTrackFrozen':
              module._openaxe_session_set_track_frozen(
                this.session,
                message.trackId | 0,
                message.frozen ? 1 : 0,
                message.frozenClipId | 0,
              )
              if (reply) reply.ok = true
              break
            case 'freezeTrack': {
              const numFrames = Math.min(48000 * 120, Math.max(256, message.numFrames | 0))
              const ptrL = module._malloc(numFrames * BYTES_PER_FLOAT)
              const ptrR = module._malloc(numFrames * BYTES_PER_FLOAT)
              try {
                const rendered = module._openaxe_session_render_offline(
                  this.session,
                  BigInt(Math.max(0, Math.floor(message.startFrame || 0))),
                  numFrames,
                  message.trackId | 0,
                  0,
                  ptrL,
                  ptrR,
                )
                const ok =
                  rendered > 0 &&
                  module._openaxe_session_put_clip(
                    this.session,
                    message.frozenClipId | 0,
                    ptrL,
                    ptrR,
                    rendered,
                    sampleRate,
                  ) === 1
                if (ok) {
                  module._openaxe_session_set_track_frozen(
                    this.session,
                    message.trackId | 0,
                    1,
                    message.frozenClipId | 0,
                  )
                }
                if (reply) reply.ok = ok
              } finally {
                module._free(ptrL)
                module._free(ptrR)
              }
              break
            }
            case 'drainMidiOut': {
              const maxEv = 64
              const ptr = module._malloc(maxEv * 3)
              try {
                const count = module._openaxe_session_drain_midi_out(this.session, ptr, maxEv)
                const events = []
                for (let i = 0; i < count; i++) {
                  events.push([
                    module.HEAPU8[ptr + i * 3],
                    module.HEAPU8[ptr + i * 3 + 1],
                    module.HEAPU8[ptr + i * 3 + 2],
                  ])
                }
                if (reply) {
                  reply.ok = true
                  reply.events = events
                }
              } finally {
                module._free(ptr)
              }
              break
            }
            default:
              if (reply) reply.ok = false
          }
          break
        }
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
        // Per-input peaks of every mixer, after each input's own strip. The core
        // answers -1 for a block that is not a mixer, or past the last input.
        case 'mixerInputMeters': {
          const out = {}
          if (typeof module._openaxe_get_mixer_input_meter === 'function') {
            for (const [jsId, coreBlock] of this.blockByJs) {
              const peaks = []
              for (;;) {
                const peak = module._openaxe_get_mixer_input_meter(
                  this.graph,
                  coreBlock,
                  peaks.length,
                )
                if (peak < 0) break
                peaks.push(peak)
              }
              if (peaks.length > 0) out[jsId] = peaks
            }
          }
          reply.mixerInputMeters = out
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
          if (this.synth) {
            module._openaxe_synth_destroy(this.synth)
            this.synth = null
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
    if (typeof message.op === 'string' && message.op.startsWith('synth')) {
      this.handleSynth(module, message, reply)
      return
    }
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
   * OpenAxeMidiSynth ops (native SoundFont2 tab synthesizer), multiplexed over
   * the same request-reply channel as `player` (`synth*` op prefix).
   */
  handleSynth(module, message, reply) {
    const synth = this.synth
    if (!synth) {
      if (reply) reply.error = 'this build has no midi synth'
      return
    }
    switch (message.op) {
      case 'synthSf2LoadBegin':
        if (!module._openaxe_synth_sf2_load_begin(synth, message.totalBytes | 0)) {
          if (reply) reply.error = 'SoundFont is empty or exceeds size limit'
          return
        }
        break
      case 'synthSf2LoadWrite': {
        const data =
          message.data instanceof Uint8Array ? message.data : new Uint8Array(message.data)
        if (data.length > 0) {
          const ptr = module._malloc(data.length)
          try {
            module.HEAPU8.set(data, ptr)
            const written = module._openaxe_synth_sf2_load_write(
              synth,
              message.offset | 0,
              ptr,
              data.length,
            )
            if (written !== data.length) {
              if (reply) reply.error = 'SoundFont chunk write failed'
              return
            }
          } finally {
            module._free(ptr)
          }
        }
        break
      }
      case 'synthSf2LoadEnd':
        if (!module._openaxe_synth_sf2_load_end(synth)) {
          if (reply) reply.error = 'invalid or corrupt SF2 SoundFont'
          return
        }
        break
      case 'synthSf2Unload':
        module._openaxe_synth_sf2_unload(synth)
        break
      case 'synthLoadSong': {
        const trackIsPercussion =
          message.trackIsPercussion instanceof Int32Array
            ? message.trackIsPercussion
            : new Int32Array(message.trackIsPercussion ?? [])
        const eventTimes =
          message.eventTimes instanceof Float64Array
            ? message.eventTimes
            : new Float64Array(message.eventTimes ?? [])
        const eventData =
          message.eventData instanceof Int32Array
            ? message.eventData
            : new Int32Array(message.eventData ?? [])
        const clickTimes =
          message.clickTimes instanceof Float64Array
            ? message.clickTimes
            : new Float64Array(message.clickTimes ?? [])
        const clickAccents =
          message.clickAccents instanceof Int32Array
            ? message.clickAccents
            : new Int32Array(message.clickAccents ?? [])

        const trackCount = trackIsPercussion.length
        const eventCount = eventTimes.length
        const clickCount = clickTimes.length
        const trackPtr = trackCount > 0 ? module._malloc(trackCount * 4) : 0
        const evTimesPtr = eventCount > 0 ? module._malloc(eventCount * 8) : 0
        const evDataPtr = eventData.length > 0 ? module._malloc(eventData.length * 4) : 0
        const clickTimesPtr = clickCount > 0 ? module._malloc(clickCount * 8) : 0
        const clickAccentsPtr =
          clickAccents.length > 0 ? module._malloc(clickAccents.length * 4) : 0

        try {
          if (trackPtr) module.HEAP32.set(trackIsPercussion, trackPtr >> 2)
          if (evTimesPtr) module.HEAPF64.set(eventTimes, evTimesPtr >> 3)
          if (evDataPtr) module.HEAP32.set(eventData, evDataPtr >> 2)
          if (clickTimesPtr) module.HEAPF64.set(clickTimes, clickTimesPtr >> 3)
          if (clickAccentsPtr) module.HEAP32.set(clickAccents, clickAccentsPtr >> 2)

          const ok = module._openaxe_synth_load_song(
            synth,
            message.durationSec,
            trackCount,
            trackPtr,
            evTimesPtr,
            evDataPtr,
            eventCount,
            clickTimesPtr,
            clickAccentsPtr,
            clickCount,
          )
          if (!ok) {
            if (reply) reply.error = 'failed to load synth song'
            return
          }
        } finally {
          if (trackPtr) module._free(trackPtr)
          if (evTimesPtr) module._free(evTimesPtr)
          if (evDataPtr) module._free(evDataPtr)
          if (clickTimesPtr) module._free(clickTimesPtr)
          if (clickAccentsPtr) module._free(clickAccentsPtr)
        }
        break
      }
      case 'synthUnloadSong':
        module._openaxe_synth_unload_song(synth)
        break
      case 'synthPlay':
        module._openaxe_synth_play(synth)
        break
      case 'synthPause':
        module._openaxe_synth_pause(synth)
        break
      case 'synthSeek':
        module._openaxe_synth_seek(synth, message.seconds)
        break
      case 'synthSetSpeed':
        module._openaxe_synth_set_speed(synth, message.value)
        break
      case 'synthSetSemitones':
        module._openaxe_synth_set_semitones(synth, message.value | 0)
        break
      case 'synthSetVolume':
        module._openaxe_synth_set_volume(synth, message.value)
        break
      case 'synthSetLoop':
        module._openaxe_synth_set_loop(
          synth,
          message.startSec,
          message.endSec,
          message.enabled ? 1 : 0,
        )
        break
      case 'synthSetCountIn':
        module._openaxe_synth_set_count_in(
          synth,
          message.clicks | 0,
          message.interval,
          message.accent | 0 || 4,
        )
        break
      case 'synthSetMetronome':
        module._openaxe_synth_set_metronome(synth, message.enabled ? 1 : 0, message.volume)
        break
      case 'synthSetTrackMute':
        module._openaxe_synth_set_track_mute(synth, message.track | 0, message.muted ? 1 : 0)
        break
      case 'synthSetTrackSolo':
        module._openaxe_synth_set_track_solo(synth, message.track | 0, message.solo ? 1 : 0)
        break
      case 'synthSetTrackVolume':
        module._openaxe_synth_set_track_volume(synth, message.track | 0, message.volume)
        break
      case 'synthSetTrackPan':
        module._openaxe_synth_set_track_pan(synth, message.track | 0, message.pan)
        break
      case 'synthSetTrackProgram':
        module._openaxe_synth_set_track_program(synth, message.track | 0, message.program | 0)
        break
      case 'synthSetReverbMix':
        module._openaxe_synth_set_reverb_mix(synth, message.mix)
        break
      case 'synthSetChorusMix':
        module._openaxe_synth_set_chorus_mix(synth, message.mix)
        break
      case 'synthStatus':
        break
      default:
        if (reply) reply.error = `unknown synth op "${message.op}"`
        return
    }
    if (reply) {
      const SYNTH_RATE = 48000
      const hasSong = module._openaxe_synth_has_song(synth) === 1
      reply.ok = true
      reply.player = {
        position: Math.round(module._openaxe_synth_position(synth) * SYNTH_RATE),
        length: Math.round(module._openaxe_synth_duration(synth) * SYNTH_RATE),
        sampleRate: hasSong ? SYNTH_RATE : 0,
        playing: module._openaxe_synth_is_playing(synth) === 1,
        meter: module._openaxe_synth_get_meter(synth),
        counting: module._openaxe_synth_is_counting(synth) === 1,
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
    // Hardware relays (issue #566): input/output 1 are the interface's raw
    // channels. Disconnected, input 1 arrives with no channels and the core
    // sees none; output 1 is overwritten every quantum either way.
    const hwInput = inputs[1] ?? []
    const hwOutput = outputs[1] ?? []
    const hwOutCh = this.hasProcessIo ? Math.min(hwOutput.length, HW_CHANNELS) : 0
    if (this.hasProcessIo) {
      const hwInCh = Math.min(hwInput.length, HW_CHANNELS)
      for (let c = 0; c < hwInCh; c++) module.HEAPF32.set(hwInput[c], this.hwIn[c] >> 2)
      module._openaxe_process_io(
        this.graph,
        this.inPtrs,
        2,
        this.outPtrs,
        2,
        this.hwInPtrs,
        hwInCh,
        this.hwOutPtrs,
        hwOutCh,
        FRAMES,
      )
    } else {
      module._openaxe_process(this.graph, this.inPtrs, 2, this.outPtrs, 2, FRAMES)
    }

    if (this.globalMixer) {
      if (this.metronome) {
        module._openaxe_metronome_render(this.metronome, this.metL, this.metR, FRAMES)
      } else {
        module.HEAPF32.fill(0, this.metL >> 2, (this.metL >> 2) + FRAMES)
        module.HEAPF32.fill(0, this.metR >> 2, (this.metR >> 2) + FRAMES)
      }
      module.HEAPF32.fill(0, this.plrL >> 2, (this.plrL >> 2) + FRAMES)
      module.HEAPF32.fill(0, this.plrR >> 2, (this.plrR >> 2) + FRAMES)
      if (this.player) {
        try {
          module._openaxe_player_render(this.player, this.plrPtrs, 2, FRAMES)
        } catch (error) {
          console.error('[rig] backing-track player render failed:', error)
          this.player = null
        }
      }
      module.HEAPF32.fill(0, this.tabL >> 2, (this.tabL >> 2) + FRAMES)
      module.HEAPF32.fill(0, this.tabR >> 2, (this.tabR >> 2) + FRAMES)
      if (this.synth) {
        try {
          module._openaxe_synth_render(this.synth, this.tabPtrs, 2, FRAMES)
        } catch (error) {
          console.error('[rig] midi synth render failed:', error)
          this.synth = null
        }
      }
      for (let p = 0; p < this.railPorts; p++) {
        module._openaxe_copy_rail_output(this.graph, p, this.rigPortL[p], this.rigPortR[p], FRAMES)
      }
      module._openaxe_global_mixer_process_multi(
        this.globalMixer,
        this.rigPortLPtrs,
        this.rigPortRPtrs,
        this.metL,
        this.metR,
        this.plrL,
        this.plrR,
        this.tabL,
        this.tabR,
        this.mixOutLPtrs,
        this.mixOutRPtrs,
        FRAMES,
      )
      const output = outputs[0] ?? []
      const mainOutL = module.HEAPF32.subarray(
        this.mixOutL[0] >> 2,
        (this.mixOutL[0] >> 2) + FRAMES,
      )
      const mainOutR = module.HEAPF32.subarray(
        this.mixOutR[0] >> 2,
        (this.mixOutR[0] >> 2) + FRAMES,
      )
      if (this.session) {
        module._openaxe_session_process(
          this.session,
          this.inL,
          this.inR,
          this.sessL,
          this.sessR,
          FRAMES,
        )
        const sL = module.HEAPF32.subarray(this.sessL >> 2, (this.sessL >> 2) + FRAMES)
        const sR = module.HEAPF32.subarray(this.sessR >> 2, (this.sessR >> 2) + FRAMES)
        for (let i = 0; i < FRAMES; i++) {
          mainOutL[i] += sL[i]
          mainOutR[i] += sR[i]
        }
      }
      output[0]?.set(mainOutL)
      output[1]?.set(mainOutR)

      if (hwOutCh > 0) {
        for (let p = 1; p < this.railPorts; p++) {
          const code = module._openaxe_get_rail_output_hw_code(this.graph, p)
          let left = -1
          let right = -1
          if (code >= 1 && code <= HW_CHANNELS) {
            left = right = code - 1
          } else if (code > 100 && code - 100 < HW_CHANNELS) {
            left = code - 100 - 1
            right = left + 1
          }
          if (left < 0 || left >= hwOutCh || right >= hwOutCh) continue
          const srcL = module.HEAPF32.subarray(
            this.mixOutL[p] >> 2,
            (this.mixOutL[p] >> 2) + FRAMES,
          )
          const srcR = module.HEAPF32.subarray(
            this.mixOutR[p] >> 2,
            (this.mixOutR[p] >> 2) + FRAMES,
          )
          if (left === right) {
            const dst = module.HEAPF32.subarray(
              this.hwOut[left] >> 2,
              (this.hwOut[left] >> 2) + FRAMES,
            )
            for (let i = 0; i < FRAMES; i++) dst[i] += 0.5 * (srcL[i] + srcR[i])
          } else {
            const dstL = module.HEAPF32.subarray(
              this.hwOut[left] >> 2,
              (this.hwOut[left] >> 2) + FRAMES,
            )
            const dstR = module.HEAPF32.subarray(
              this.hwOut[right] >> 2,
              (this.hwOut[right] >> 2) + FRAMES,
            )
            for (let i = 0; i < FRAMES; i++) {
              dstL[i] += srcL[i]
              dstR[i] += srcR[i]
            }
          }
        }
        for (let c = 0; c < hwOutCh; c++) {
          hwOutput[c].set(
            module.HEAPF32.subarray(this.hwOut[c] >> 2, (this.hwOut[c] >> 2) + FRAMES),
          )
        }
      }
      return true
    }

    if (hwOutCh > 0) {
      for (let c = 0; c < hwOutCh; c++) {
        hwOutput[c].set(module.HEAPF32.subarray(this.hwOut[c] >> 2, (this.hwOut[c] >> 2) + FRAMES))
      }
    }
    if (this.player) {
      try {
        module._openaxe_player_render(this.player, this.outPtrs, 2, FRAMES)
      } catch (error) {
        console.error('[rig] backing-track player render failed:', error)
        this.player = null
      }
    }
    if (this.synth) {
      try {
        module._openaxe_synth_render(this.synth, this.outPtrs, 2, FRAMES)
      } catch (error) {
        console.error('[rig] midi synth render failed:', error)
        this.synth = null
      }
    }

    const output = outputs[0] ?? []
    output[0]?.set(module.HEAPF32.subarray(this.outL >> 2, (this.outL >> 2) + FRAMES))
    output[1]?.set(module.HEAPF32.subarray(this.outR >> 2, (this.outR >> 2) + FRAMES))
    return true
  }
}

registerProcessor('nam-studio-rig-processor', OpenAxeRigProcessor)
