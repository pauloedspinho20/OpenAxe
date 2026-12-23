import type { SceneWrite } from './SceneWriter'
import { reseeds } from '../effects/paramOrder'
import { engineCompileError } from './wasmSimd'
import { COMPILED_BLOCK_KINDS } from '../effects/generatedBlockConfig'
import type { BlockKind } from './blocks/Block'
import { relayPingStateName, type RelayPingStatus } from './relayPing'

/**
 * Thin TS wrapper around the single rig `AudioWorkletProcessor`
 * (`wasm-core/openAxeRigWorklet.js`), which owns one openaxe_core module
 * and one openaxe_graph for the whole rig (issue #55). This is the web-path
 * counterpart to the desktop's OpenAxeBridge: every block kind, every
 * connection, every param, trim, bypass, model/IR load and master-bus write is
 * a message resolved against the core's C ABI inside that one worklet, so the
 * web path contains no Web Audio signal routing of its own.
 *
 * Composition rather than subclassing AudioWorkletNode (the class body must not
 * evaluate AudioWorkletNode at import time, which the jsdom unit tests don't
 * provide - same reasoning as NamAmpNode). Operations that must return a result
 * (connect rejection, model info, meters) are request-reply; param/trim/bypass/
 * master writes are fire-and-forget.
 */

const PROCESSOR_NAME = 'nam-studio-rig-processor'

const registeredContexts = new WeakMap<BaseAudioContext, Promise<void>>()
const wasmModuleByContext = new WeakMap<BaseAudioContext, Promise<WebAssembly.Module>>()

/** packages/core/include/openaxe/api.h's OpenAxeBlockKind, indexed by web BlockKind. */
export const KIND_TO_CORE: Record<BlockKind, number> = {
  'noise-gate': 0,
  compressor: 1,
  eq: 2,
  chorus: 3,
  flanger: 4,
  phaser: 5,
  tremolo: 6,
  delay: 7,
  reverb: 8,
  amp: 9,
  'amp-cab': 10,
  pedal: 11,
  outboard: 12,
  space: 13,
  cab: 14,
  mixer: 15,
  'ring-mod': 16,
  filter: 17,
  'pitch-shifter': 18,
  'granular-delay': 19,
  rotary: 20,
  // 21/22 were send-1/return-1; 23/24 (send-2/return-2) were retired (#566).
  send: 21,
  return: 22,
  // Reuses send-2's old ordinal: kinds are saved by name, never by ordinal,
  // and this map ships with its own WASM build.
  synth: 23,
  looper: 24,
}

/** What the core reports about a loaded capture (`openaxe_block_model_info`). */
export interface RigModelInfo {
  sampleRate: number
  hasLoudness: boolean
  loudnessDb: number
  hasInputLevel: boolean
  inputLevelDbu: number
  hasOutputLevel: boolean
  outputLevelDbu: number
  slimmable: boolean
  slimmableBreakpoints: number[]
}

export type RigConnectResult = { ok: true } | { ok: false; reason: string }

/**
 * The narrow worklet surface a block facade (RigBlock) drives. RigWorkletNode
 * implements it for the live rig; StagedRig adapts it with `stage: true`
 * baked into every message so the same RigBlock code builds the staged rig
 * (issue #367). Staged param writes bypass the rAF coalescing buffer
 * deliberately: preset builds are one-shot (no knob-drag stream to collapse),
 * and sharing the buffer would collide live/staged writes for the same
 * block id.
 */
/** Global Mixer levels: the post-fader peak of each side, [left, right]. */
export interface GlobalMixerPeaks {
  /** RIG, METRONOME, PLAYER, TABS. */
  channels: Array<[number, number]>
  master: [number, number]
}

/** What a synth block's pitch tracker hears (#595): Hz (0 = nothing confident), 0..1, note on. */
export interface SynthTracking {
  hz: number
  confidence: number
  gate: boolean
}

export interface RigBlockPort {
  setParam(blockId: string, key: string, value: number): void
  setBypass(blockId: string, bypassed: boolean): void
  setReverbAlgorithm(blockId: string, algorithm: string): void
  /** One synth config field (#592/#595; codes from effects/synthConfig.ts). */
  setSynthConfig(blockId: string, field: number, value: number): void
  /** A Send's bus, or the bus a Return reads (0 = unlinked) - issue #566. */
  setRelayLink(blockId: string, link: number): void
  /** A relay's audio-interface channel code (0 = none) - issue #566. */
  setRelayHardware(blockId: string, code: number): void
  /** Mute a relay's output (issue #566). */
  setRelayMuted(blockId: string, muted: boolean): void
  /** A hardware Return's latency for delay compensation, ms (0 = off) - issue #566. */
  setRelayCompensation(blockId: string, ms: number): void
  setTrim(blockId: string, input?: number, output?: number): void
  /** `channel`: for a block with channels (issue #730). */
  loadModel(
    blockId: string,
    json: string,
    slimSize?: number,
    channel?: number,
  ): Promise<RigModelInfo>
  unloadModel(blockId: string, channel?: number): Promise<void>
  setSlimSize(blockId: string, slimSize: number): Promise<void>
  loadIr(blockId: string, samples: Float32Array, channel?: number): Promise<void>
  unloadIr(blockId: string, channel?: number): Promise<void>
}

interface WorkletReply {
  id: number
  ok: boolean
  error?: string
  info?: RigModelInfo | null
  meters?: Record<string, number>
  inputMeters?: Record<string, number>
  mixerInputMeters?: Record<string, number[]>
  gainReductions?: Record<string, number>
  synthTracking?: SynthTracking
  /** The core's OpenAxeLooperStatusField values, or null without a Looper. */
  looperStatus?: number[] | null
  /** loopTransfer's result, and what it read. */
  loop?: { result: number; audio?: Float32Array }
  /** Latest analyser-tap samples (mono), or absent while the tap is filling / off. */
  samples?: { in?: Float32Array; out: Float32Array }
  gateGains?: Record<string, number>
  /** relayPingPoll's raw result (issue #566). */
  ping?: { state: number; latencySamples: number; latencyMs: number; correlation: number }
  /** Core block-kind ids this WASM was built with - see assertCompiledKindsMatchConfig. */
  compiledKinds?: number[]
  /** stageCommit answered "a switch is already in flight" - the caller retries. */
  busy?: boolean
  /** switchActive answer: a fade or tail drain is in flight. */
  active?: boolean
  /** Backing-track player status after a `player` op (issue #205). */
  player?: PlayerStatus
}

/** Backing-track player state, as the core reports it (frames at the track's rate). */
export interface PlayerStatus {
  position: number
  length: number
  sampleRate: number
  playing: boolean
  meter: number
  /** A count-in is sounding; the track hasn't started yet. */
  counting?: boolean
}

function ensureWorkletRegistered(context: AudioContext): Promise<void> {
  let promise = registeredContexts.get(context)
  if (!promise) {
    promise = context.audioWorklet.addModule('/wasm-core/openAxeRigWorklet.js')
    registeredContexts.set(context, promise)
  }
  return promise
}

/**
 * Compile the core WASM on the main thread, streaming, so compilation starts
 * as the ~1MB download arrives instead of only after it lands in memory.
 * AudioWorkletGlobalScope can't be trusted to have fetch(), so the fetch stays
 * here; the compiled `WebAssembly.Module` (structured-cloneable) is what gets
 * handed to the worklet, which skips its own compile.
 *
 * `compileStreaming` rejects when the host doesn't send `application/wasm`, so
 * the same response is buffered as a fallback - a MIME gap costs only the
 * streaming overlap, not correctness. `response.clone()` lets the fallback
 * reuse the already in-flight download rather than fetching twice.
 */
function fetchWasmModule(context: AudioContext): Promise<WebAssembly.Module> {
  let promise = wasmModuleByContext.get(context)
  if (!promise) {
    promise = (async () => {
      const response = await fetch('/wasm-core/openaxe_core.wasm')
      if (typeof WebAssembly.compileStreaming === 'function') {
        try {
          return await WebAssembly.compileStreaming(response.clone())
        } catch {
          // Fall through to the buffered path below.
        }
      }
      try {
        return await WebAssembly.compile(await response.arrayBuffer())
      } catch (cause) {
        throw engineCompileError(cause)
      }
    })()
    wasmModuleByContext.set(context, promise)
  }
  return promise
}

const NUDGE_MS = 250

/** Interface channels the worklet's hardware input/output carry (issue #566). */
export const HARDWARE_CHANNELS = 16

export class RigWorkletNode {
  /** The worklet itself - connect audio to and from this. */
  readonly node: AudioWorkletNode

  private nextMessageId = 1
  private readonly pending = new Map<number, (reply: WorkletReply) => void>()

  // setParam calls are buffered and flushed once per animation frame so a fast
  // knob drag (hundreds of input events/sec) collapses to at most one message
  // per block/key per frame, instead of allocating a Promise + IPC round-trip
  // per event. The final value for each key wins.
  private readonly paramBuffer = new Map<string, { blockId: string; key: string; value: number }>()
  private paramRafHandle: number | null = null

  private constructor(node: AudioWorkletNode) {
    this.node = node
    this.node.port.onmessage = (event: MessageEvent<WorkletReply>) => {
      const resolve = this.pending.get(event.data.id)
      if (!resolve) return
      this.pending.delete(event.data.id)
      resolve(event.data)
    }
  }

  static async create(context: AudioContext): Promise<RigWorkletNode> {
    const [, wasmModule] = await Promise.all([
      ensureWorkletRegistered(context),
      fetchWasmModule(context),
    ])
    const node = new AudioWorkletNode(context, PROCESSOR_NAME, {
      // Input/output 1 carry the audio interface's raw channels for hardware
      // Send/Return relays (issue #566). They stay unconnected - and cost a
      // few silent copies per quantum - until a hardware relay is placed.
      numberOfInputs: 2,
      numberOfOutputs: 2,
      outputChannelCount: [2, HARDWARE_CHANNELS],
      // reverbKind: the worklet needs to recognise reverb blocks to route the
      // ReverbControl abstraction, and used to carry its own copy of the
      // ordinal. That copy went stale in #330 (9 vs 8) and silently swallowed
      // every reverb param write, so KIND_TO_CORE is now the single source and
      // the worklet is told rather than told twice.
      processorOptions: { wasmModule, reverbKind: KIND_TO_CORE.reverb },
    })
    const rig = new RigWorkletNode(node)
    // Deliberately not awaited: this is a diagnostic, and blocking engine
    // startup on a reply that may never arrive would turn a config mismatch
    // into a dead app.
    void rig.assertCompiledKindsMatchConfig()
    return rig
  }

  /**
   * Cross-check the WASM against `effects.config.json` (issue #313).
   *
   * `apps/web/public/wasm-core/openaxe_core.wasm` is a checked-in artifact
   * that only a manual `scripts/build-core-wasm.sh` regenerates, so flipping a
   * kind's `compiled` flag and forgetting the rebuild leaves the palette and
   * the engine disagreeing about which blocks exist - the kind of drift that
   * otherwise shows up as a block that silently refuses to be added. Asking
   * the core directly is the only check that can catch it; a generated file
   * compared against another generated file could not.
   *
   * A mismatch is logged rather than thrown: the app is still usable for every
   * kind both sides agree on, and taking the whole engine down over a stale
   * artifact would be worse than the drift.
   */
  private async assertCompiledKindsMatchConfig(): Promise<void> {
    const maxKind = Math.max(...Object.values(KIND_TO_CORE))
    const reply = await this.request({ type: 'compiledKinds', maxKind })
    const fromCore = reply.compiledKinds
    if (!reply.ok || !Array.isArray(fromCore)) return
    const coreKinds = new Set(fromCore)
    const drift: string[] = []
    for (const [kind, coreId] of Object.entries(KIND_TO_CORE) as [BlockKind, number][]) {
      const inConfig = COMPILED_BLOCK_KINDS.has(kind)
      const inCore = coreKinds.has(coreId)
      if (inConfig !== inCore) {
        drift.push(
          `${kind} (config: ${inConfig ? 'compiled' : 'omitted'}, wasm: ${inCore ? 'compiled' : 'omitted'})`,
        )
      }
    }
    if (drift.length > 0) {
      console.error(
        '[rig] the prebuilt WASM disagrees with packages/core/effects.config.json - ' +
          'run `bash scripts/build-core-wasm.sh` and re-commit the artifacts. Drift: ' +
          drift.join(', '),
      )
    }
  }

  /** Send one message and resolve with the worklet's reply. */
  private request(
    message: Record<string, unknown>,
    transfer?: Transferable[],
  ): Promise<WorkletReply> {
    const id = this.nextMessageId++
    return new Promise<WorkletReply>((resolve) => {
      this.pending.set(id, resolve)
      this.node.port.postMessage({ ...message, id }, transfer ?? [])
    })
  }

  private loadsOut = 0
  private nudgeTimer: ReturnType<typeof setInterval> | undefined

  /**
   * A model or IR load. While audio runs the worklet does it a little per buffer
   * (issue #730). It cannot tell on its own that audio has stopped, so it is
   * nudged now and then until every load is in.
   */
  private async load(
    message: Record<string, unknown>,
    transfer?: Transferable[],
  ): Promise<WorkletReply> {
    if (this.node.context?.state !== 'running') {
      if (message.channel === undefined) return this.request(message, transfer)
      // Only the queued way knows channels; with nothing playing it can run at once.
      const reply = this.request({ ...message, live: true }, transfer)
      this.node.port.postMessage({ type: 'finishLoads' })
      return reply
    }
    this.loadsOut++
    this.nudgeTimer ??= setInterval(
      () => this.node.port.postMessage({ type: 'nudgeLoads' }),
      NUDGE_MS,
    )
    try {
      return await this.request({ ...message, live: true }, transfer)
    } finally {
      if (--this.loadsOut === 0) {
        clearInterval(this.nudgeTimer)
        this.nudgeTimer = undefined
      }
    }
  }

  /** Fire-and-forget write; failures surface as a console warning, not a throw. */
  private send(message: Record<string, unknown>): void {
    void this.request(message).then((reply) => {
      if (!reply.ok && reply.error) console.warn(`[rig] ${message.type}: ${reply.error}`)
    })
  }

  // ── Backing-track player (issue #205) ───────────────────────────────────

  /**
   * One backing-track player op (see the worklet's handlePlayer). Rejects
   * with the worklet's error; resolves with the player's status after the op.
   */
  async player(
    op: string,
    args: Record<string, unknown> = {},
    transfer?: Transferable[],
  ): Promise<PlayerStatus> {
    const reply = await this.request({ type: 'player', op, ...args }, transfer)
    if (!reply.ok || !reply.player) throw new Error(reply.error ?? `player ${op} failed`)
    return reply.player
  }

  // ── Topology ────────────────────────────────────────────────────────────

  addBlock(id: string, kind: BlockKind, row: number, col: number): Promise<void> {
    // The block id travels in a dedicated `block` field: `request` uses the
    // message's `id` field for its own request/reply correlation counter, so any
    // semantic id that rode in under `id` would be clobbered before the worklet
    // saw it (which is how loadModel hit "unknown block" after the rig migration).
    return this.request({ type: 'addBlock', block: id, kind: KIND_TO_CORE[kind], row, col }).then(
      (r) => {
        if (!r.ok) throw new Error(r.error ?? 'addBlock failed')
      },
    )
  }

  removeBlock(id: string): Promise<void> {
    return this.request({ type: 'removeBlock', block: id }).then((r) => {
      if (!r.ok) throw new Error(r.error ?? 'removeBlock failed')
    })
  }

  moveBlock(id: string, row: number, col: number): Promise<void> {
    return this.request({ type: 'moveBlock', block: id, row, col }).then((r) => {
      if (!r.ok) throw new Error(r.error ?? 'moveBlock failed')
    })
  }

  async connect(
    from: { blockId: string; port: number },
    to: { blockId: string; port: number },
    id: string,
  ): Promise<RigConnectResult> {
    // The worklet's `toCoreBlock` maps the 'IN'/'OUT' rail sentinels itself, so
    // the raw block ids are forwarded untouched - converting them here (to -1/-2)
    // would make the worklet's rail check (which compares against the strings)
    // miss, and every IN/OUT rail edge would be rejected as an "unknown block",
    // so signal never entered any block (only the pre-graph input/tuner moved).
    const reply = await this.request({
      type: 'connect',
      fromId: from.blockId,
      fromPort: from.port,
      toId: to.blockId,
      toPort: to.port,
      edgeId: id,
    })
    return reply.ok ? { ok: true } : { ok: false, reason: reply.error ?? 'connection rejected' }
  }

  disconnect(edgeId: string): Promise<void> {
    return this.request({ type: 'disconnect', edgeId }).then((r) => {
      if (!r.ok) throw new Error(r.error ?? 'disconnect failed')
    })
  }

  // ── Params / trims / bypass / master ────────────────────────────────────

  setParam(blockId: string, key: string, value: number): void {
    this.paramBuffer.set(`${blockId}|${key}`, { blockId, key, value })
    if (this.paramRafHandle === null) {
      const flush = () => {
        this.paramRafHandle = null
        this.flushParams()
      }
      this.paramRafHandle =
        typeof requestAnimationFrame === 'function'
          ? requestAnimationFrame(flush)
          : (setTimeout(flush, 0) as unknown as number)
    }
  }

  private flushParams(): void {
    if (this.paramBuffer.size === 0) return
    // A delay's model first: the engine resets its other params with it.
    const changes = [...this.paramBuffer.values()]
    changes.sort((a, b) => Number(reseeds(b.key)) - Number(reseeds(a.key)))
    for (const { blockId, key, value } of changes) {
      this.send({ type: 'setParam', block: blockId, key, value })
    }
    this.paramBuffer.clear()
  }

  setBypass(blockId: string, bypassed: boolean): void {
    this.send({ type: 'setBypass', block: blockId, bypassed })
  }

  /**
   * One field of a synth block's structured config (#592) - field/value as
   * openaxe/api.h's OpenAxeSynthConfigField documents them (e.g. field 8 =
   * note source: 0 MIDI, 1 input pitch, 2 both). The panel (#595) builds on
   * this.
   */
  setSynthConfig(blockId: string, field: number, value: number): void {
    this.send({ type: 'setSynthConfig', block: blockId, field, value })
  }

  /**
   * One MIDI message for the core's synth blocks (#593), to play `offset`
   * frames into the worklet's next render quantum (see midi/synthMidi.ts).
   * Fire-and-forget: no id, so no reply round-trip per note.
   */
  synthMidi(bytes: Uint8Array, offset: number): void {
    this.node.port.postMessage({ type: 'synthMidi', bytes: Array.from(bytes), offset })
  }

  /** A press on the rig's Looper, at `frame` of the context's clock or at once. No reply. */
  looperPedal(command: number, pressed: boolean, hasRelease: boolean, frame?: number): void {
    this.node.port.postMessage({ type: 'looperPedal', command, pressed, hasRelease, frame })
  }

  async looperStatus(): Promise<number[] | null> {
    return (await this.request({ type: 'looperStatus' })).looperStatus ?? null
  }

  /** One step of moving a loop in or out (issue #717); see looper/loopFiles.ts. */
  async loopTransfer(
    op: number,
    offset: number,
    frames: number,
    audio?: Float32Array<ArrayBuffer>,
  ): Promise<{ result: number; audio?: Float32Array } | null> {
    const message = { type: 'loopTransfer', op, offset, frames, audio }
    return (await this.request(message, audio && [audio.buffer])).loop ?? null
  }

  /** Set a reverb block's algorithm (hall/room/plate/early-reflections). */
  setReverbAlgorithm(blockId: string, algorithm: string): void {
    this.send({ type: 'setReverbAlgorithm', block: blockId, algorithm })
  }

  setRelayLink(blockId: string, link: number): void {
    this.send({ type: 'setRelayLink', block: blockId, link })
  }

  setRelayHardware(blockId: string, code: number): void {
    this.send({ type: 'setRelayHardware', block: blockId, code })
  }

  setRelayMuted(blockId: string, muted: boolean): void {
    this.send({ type: 'setRelayMuted', block: blockId, muted })
  }

  setRelayCompensation(blockId: string, ms: number): void {
    this.send({ type: 'setRelayCompensation', block: blockId, ms })
  }

  /** Start a hardware latency ping (issue #566); false when the core refuses. */
  async startRelayPing(outCode: number, inCode: number): Promise<boolean> {
    const reply = await this.request({ type: 'relayPingStart', out: outCode, in: inCode })
    return reply.ok
  }

  async pollRelayPing(): Promise<RelayPingStatus> {
    const reply = await this.request({ type: 'relayPingPoll' })
    const raw = reply.ping
    if (!raw) return { state: 'failed', correlation: 0 }
    const state = relayPingStateName(raw.state)
    return state === 'measured'
      ? {
          state,
          latencySamples: raw.latencySamples,
          latencyMs: raw.latencyMs,
          correlation: raw.correlation,
        }
      : { state, correlation: raw.correlation }
  }

  setTrim(blockId: string, input?: number, output?: number): void {
    this.send({ type: 'setTrim', block: blockId, input, output })
  }

  setMasterLevel(level: number): void {
    this.send({ type: 'setMasterLevel', level })
  }

  setMasterMuted(muted: boolean): void {
    this.send({ type: 'setMasterMuted', muted })
  }

  setTunerMuted(muted: boolean): void {
    this.send({ type: 'setTunerMuted', tunerMuted: muted })
  }

  setRailInputConfig(port: number, hwCode: number, trim: number, muted: boolean): void {
    this.send({ type: 'setRailInputConfig', port, hwCode, trim, muted })
  }

  setRailOutputConfig(port: number, hwCode: number, level: number, muted: boolean): void {
    this.send({ type: 'setRailOutputConfig', port, hwCode, level, muted })
  }

  /** The tuner port stays in Web Audio (useAudioEngine), so it is not sent. */
  setRailLiveState(auditionPort: number, liveMuted: boolean): void {
    this.send({ type: 'setRailLiveState', auditionPort, liveMuted })
  }

  metronomeSend(op: string, payload: Record<string, unknown> = {}): void {
    this.send({ type: 'metronome', op, ...payload })
  }

  globalMixerSend(op: string, payload: Record<string, unknown> = {}): void {
    this.send({ type: 'globalMixer', op, ...payload })
  }

  async globalMixerMeters(): Promise<GlobalMixerPeaks | null> {
    try {
      const reply = (await this.request({ type: 'globalMixer', op: 'meters' })) as {
        ok?: boolean
        channels?: GlobalMixerPeaks['channels']
        master?: GlobalMixerPeaks['master']
      }
      if (!reply.ok || !Array.isArray(reply.channels)) return null
      return { channels: reply.channels, master: reply.master ?? [0, 0] }
    } catch {
      return null
    }
  }

  // ── NAM models / IR ─────────────────────────────────────────────────────

  /** Load a capture from its .nam JSON content. Rejects if the core refuses it. */
  async loadModel(
    blockId: string,
    json: string,
    slimSize?: number,
    channel?: number,
  ): Promise<RigModelInfo> {
    const bytes = new TextEncoder().encode(json)
    const reply = await this.load(
      {
        type: 'loadModel',
        block: blockId,
        channel,
        bytes: bytes.buffer,
        byteLength: bytes.byteLength,
        ...(slimSize === undefined ? {} : { slimSize }),
      },
      [bytes.buffer],
    )
    if (!reply.ok || !reply.info)
      throw new Error(reply.error ?? 'the core could not load this model')
    return reply.info
  }

  async unloadModel(blockId: string, channel?: number): Promise<void> {
    await this.load({ type: 'unloadModel', block: blockId, channel })
  }

  async setSlimSize(blockId: string, slimSize: number): Promise<void> {
    await this.request({ type: 'setSlimSize', block: blockId, value: slimSize })
  }

  /** Install a decoded (mono, context-rate) IR on a cab block. */
  async loadIr(blockId: string, samples: Float32Array, channel?: number): Promise<void> {
    await this.load({ type: 'loadIr', block: blockId, samples, channel }, [samples.buffer])
  }

  async unloadIr(blockId: string, channel?: number): Promise<void> {
    await this.load({ type: 'unloadIr', block: blockId, channel })
  }

  // ── Gapless staged switching (issue #367) ─────────────────────────────
  // The staged graph is built with the same messages as the live rig plus
  // `stage: true`, then made live by stageCommit's crossfade. Staged param
  // writes skip the rAF coalescing buffer (see RigBlockPort).

  // ── Scenes (issue #712) ───────────────────────────────────────────────

  /** Give the live or staged graph its eight scenes. False when the WASM is too old. */
  async enableScenes(stage: boolean): Promise<boolean> {
    return (await this.request({ type: 'enableScenes', stage })).ok
  }

  // ── Channels (issue #730) ─────────────────────────────────────────────

  /** Give the live or staged graph channels. Before enableScenes; false when it cannot. */
  async enableChannels(stage: boolean): Promise<boolean> {
    return (await this.request({ type: 'enableChannels', stage })).ok
  }

  selectChannel(blockId: string, channel: number, stage: boolean): void {
    // Knob moves still waiting for a frame belong to the channel being left.
    if (!stage) this.flushParams()
    this.send({ type: 'selectChannel', block: blockId, channel, stage })
  }

  /** Apply block writes to one channel, whether or not it plays. */
  writeChannel(blockId: string, channel: number, writes: SceneWrite[], stage: boolean): void {
    if (!stage) this.flushParams()
    this.send({ type: 'writeChannel', block: blockId, channel, writes, stage })
  }

  setChannelLoading(blockId: string, channel: number, loading: boolean, stage: boolean): void {
    this.send({ type: 'setChannelLoading', block: blockId, channel, loading, stage })
  }

  clearChannel(blockId: string, channel: number, stage: boolean): void {
    this.send({ type: 'clearChannel', block: blockId, channel, stage })
  }

  recallScene(scene: number, stage: boolean): void {
    // Knob moves still waiting for a frame belong to the scene being left.
    if (!stage) this.flushParams()
    this.send({ type: 'recallScene', scene, stage })
  }

  setSceneLevel(scene: number, level: number, stage: boolean): void {
    this.send({ type: 'setSceneLevel', scene, level, stage })
  }

  /** Apply block writes to a scene that is not playing, without a sound. */
  writeScene(scene: number, writes: SceneWrite[], stage: boolean): void {
    this.send({ type: 'writeScene', scene, writes, stage })
  }

  /** Open a staged graph for the next rig. Throws when the WASM is too old. */
  async stageBegin(): Promise<void> {
    const reply = await this.request({ type: 'stageBegin' })
    if (!reply.ok) throw new Error(reply.error ?? 'stageBegin failed')
  }

  /**
   * Crossfade the staged rig live. Returns 'committed', or 'busy' when a
   * previous switch is still fading/draining (the staged graph is kept -
   * retry). Throws on any other failure.
   *
   * `idle` tells the worklet that nothing is being rendered (audio not started
   * yet, no output device, interrupted): it then completes the switch at once
   * instead of leaving it for a process() call that may never come.
   */
  async stageCommit(fadeMs: number, drainMs: number): Promise<'committed' | 'busy'> {
    const idle = this.node.context.state !== 'running'
    const reply = await this.request({ type: 'stageCommit', fadeMs, drainMs, idle })
    if (reply.ok) return 'committed'
    if (reply.busy) return 'busy'
    throw new Error(reply.error ?? 'stageCommit failed')
  }

  /** Abandon the staged graph, if any. Never throws. */
  async stageDiscard(): Promise<void> {
    await this.request({ type: 'stageDiscard' }).catch(() => {})
  }

  /** True while a fade or tail drain is in flight. */
  async switchActive(): Promise<boolean> {
    const reply = await this.request({ type: 'switchActive' }).catch(() => null)
    return reply?.ok === true && reply.active === true
  }

  addBlockStaged(id: string, kind: BlockKind, row: number, col: number): Promise<void> {
    return this.request({
      type: 'addBlock',
      block: id,
      kind: KIND_TO_CORE[kind],
      row,
      col,
      stage: true,
    }).then((r) => {
      if (!r.ok) throw new Error(r.error ?? 'addBlock (staged) failed')
    })
  }

  async connectStaged(
    from: { blockId: string; port: number },
    to: { blockId: string; port: number },
    id: string,
  ): Promise<RigConnectResult> {
    const reply = await this.request({
      type: 'connect',
      fromId: from.blockId,
      fromPort: from.port,
      toId: to.blockId,
      toPort: to.port,
      edgeId: id,
      stage: true,
    })
    return reply.ok ? { ok: true } : { ok: false, reason: reply.error ?? 'connection rejected' }
  }

  setParamStaged(blockId: string, key: string, value: number): void {
    this.send({ type: 'setParam', block: blockId, key, value, stage: true })
  }

  setBypassStaged(blockId: string, bypassed: boolean): void {
    this.send({ type: 'setBypass', block: blockId, bypassed, stage: true })
  }

  setReverbAlgorithmStaged(blockId: string, algorithm: string): void {
    this.send({ type: 'setReverbAlgorithm', block: blockId, algorithm, stage: true })
  }

  /** The synth block's live tracking readout, or null for any other block. */
  async synthTracking(blockId: string): Promise<SynthTracking | null> {
    const reply = await this.request({ type: 'synthTracking', block: blockId })
    return reply.ok && reply.synthTracking ? reply.synthTracking : null
  }

  setSynthConfigStaged(blockId: string, field: number, value: number): void {
    this.send({ type: 'setSynthConfig', block: blockId, field, value, stage: true })
  }

  setRelayLinkStaged(blockId: string, link: number): void {
    this.send({ type: 'setRelayLink', block: blockId, link, stage: true })
  }

  setRelayHardwareStaged(blockId: string, code: number): void {
    this.send({ type: 'setRelayHardware', block: blockId, code, stage: true })
  }

  setRelayMutedStaged(blockId: string, muted: boolean): void {
    this.send({ type: 'setRelayMuted', block: blockId, muted, stage: true })
  }

  setRelayCompensationStaged(blockId: string, ms: number): void {
    this.send({ type: 'setRelayCompensation', block: blockId, ms, stage: true })
  }

  setTrimStaged(blockId: string, input?: number, output?: number): void {
    this.send({ type: 'setTrim', block: blockId, input, output, stage: true })
  }

  async loadModelStaged(
    blockId: string,
    json: string,
    slimSize?: number,
    channel?: number,
  ): Promise<RigModelInfo> {
    const bytes = new TextEncoder().encode(json)
    const reply = await this.load(
      {
        type: 'loadModel',
        block: blockId,
        channel,
        bytes: bytes.buffer,
        byteLength: bytes.byteLength,
        ...(slimSize === undefined ? {} : { slimSize }),
        stage: true,
      },
      [bytes.buffer],
    )
    if (!reply.ok || !reply.info)
      throw new Error(reply.error ?? 'the core could not load this model')
    return reply.info
  }

  async unloadModelStaged(blockId: string, channel?: number): Promise<void> {
    await this.load({ type: 'unloadModel', block: blockId, channel, stage: true })
  }

  async setSlimSizeStaged(blockId: string, slimSize: number): Promise<void> {
    await this.request({ type: 'setSlimSize', block: blockId, value: slimSize, stage: true })
  }

  async loadIrStaged(blockId: string, samples: Float32Array, channel?: number): Promise<void> {
    await this.load({ type: 'loadIr', block: blockId, samples, channel, stage: true }, [
      samples.buffer,
    ])
  }

  async unloadIrStaged(blockId: string, channel?: number): Promise<void> {
    await this.load({ type: 'unloadIr', block: blockId, channel, stage: true })
  }

  // ── Meters ──────────────────────────────────────────────────────────────

  /** Peak per block id from the core's own meters (openaxe_get_meter). */
  async meters(): Promise<Record<string, number>> {
    const reply = await this.request({ type: 'meters' })
    return reply.meters ?? {}
  }

  /** Post-input-trim peak per block id (openaxe_get_input_meter). */
  async inputMeters(): Promise<Record<string, number>> {
    const reply = await this.request({ type: 'inputMeters' })
    return reply.inputMeters ?? {}
  }

  /** Per-input peaks of every mixer block (openaxe_get_mixer_input_meter). */
  async mixerInputMeters(): Promise<Record<string, number[]>> {
    const reply = await this.request({ type: 'mixerInputMeters' })
    return reply.mixerInputMeters ?? {}
  }

  /** Switch a block's analysis tap on or off (openaxe_set_block_tap). Off by default. */
  setBlockTap(blockId: string, enabled: boolean): void {
    this.send({ type: 'blockTap', block: blockId, enabled })
  }

  /** Switch the master-bus tap on or off (openaxe_set_master_tap). */
  setMasterTap(enabled: boolean): void {
    this.send({ type: 'masterTap', enabled })
  }

  /** The master bus's last `count` mono samples (pre-mute), or null if the tap is off or filling. */
  async masterSamples(count: number): Promise<Float32Array | null> {
    const reply = await this.request({ type: 'masterSamples', count })
    return reply.samples?.out ?? null
  }

  /** The block's last `count` input/output samples, or null if the tap is off or still filling. */
  async blockSamples(
    blockId: string,
    count: number,
  ): Promise<{ in: Float32Array; out: Float32Array } | null> {
    const reply = await this.request({ type: 'blockSamples', block: blockId, count })
    const samples = reply.samples
    return samples?.in ? { in: samples.in, out: samples.out } : null
  }

  /** Gain reduction in dB (≤0) per block id from openaxe_get_gain_reduction. */
  async gainReductions(): Promise<Record<string, number>> {
    const reply = await this.request({ type: 'gainReductions' })
    return (reply as unknown as { gainReductions?: Record<string, number> }).gainReductions ?? {}
  }

  /** Gate openness 0..1 per block id from openaxe_get_gate_gain. */
  async gateGains(): Promise<Record<string, number>> {
    const reply = await this.request({ type: 'gateGains' })
    return (reply as unknown as { gateGains?: Record<string, number> }).gateGains ?? {}
  }

  // ── Teardown ────────────────────────────────────────────────────────────

  async dispose(): Promise<void> {
    await this.request({ type: 'dispose' }).catch(() => {})
    // Apply any buffered param writes before tearing the worklet down.
    this.flushParams()
    this.node.disconnect()
    this.pending.clear()
  }
}
