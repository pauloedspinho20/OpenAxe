/**
 * Typed wrapper around the desktop shell's `window.openAxe.*` bridge (issue
 * #15 M2). The C++ side exposes one global function per method (webview::bind
 * with dotted names, e.g. `window['openAxe.addBlock']`), each taking a
 * single object argument and resolving a Promise with JSON.
 *
 * `getOpenAxe()` returns null when the bridge isn't present, so the same
 * module can live in the web build (where it's absent) and the desktop build
 * (where the shell injects it). NativeGraphRig and the native useAudioEngine
 * build on this.
 *
 * Method/argument names mirror the C++ handlers in packages/shared/bridge/bridge.cpp
 * exactly. Block/edge ids are the web app's strings; rail jacks are the
 * numbers -1 (IN) / -2 (OUT).
 */

import type { GlobalMixerPeaks } from '../engine/RigWorkletNode'

export type OpenAxeGlobalMixerReply = OpenAxeOk & Partial<GlobalMixerPeaks>

export interface OpenAxeDevice {
  id: number
  name: string
  api: string
  isDefault: boolean
  inputChannels: number
  outputChannels: number
  preferredSampleRate: number
  isInput: boolean
  isOutput: boolean
}

export interface OpenAxeConfig {
  ok: boolean
  open: boolean
  running: boolean
  sampleRate: number
  bufferFrames: number
  /** Device round-trip latency the audio backend reports, in frames; -1 when
   * unknown or nothing is open. */
  latencyFrames: number
  /** Same figure in milliseconds, or -1 when unknown. */
  latencyMs: number
  lastError: string
  cpuLoad: number
  /** Which native shell answered. Absent on older desktop builds. */
  shell?: ShellKind
  /** Which of the host's input channels feed the rig. Plugin only, and
   * absent on older builds — the plugin owns this rather than the shared
   * store, because it describes how this instance's track is wired. */
  inputChannel?: 'stereo' | 'l' | 'r' | 'sum'
  /** Whether this instance oversamples its captures; the plugin's own, like inputChannel. */
  modelOversampling?: boolean
  /** False in a plugin, where the DAW owns the device. Absent on older builds;
   * prefer shellOwnsAudioDevice() for the synchronous check. */
  ownsAudioDevice?: boolean
}

/** The core's serialized rig, as returned by `openAxe.getState`. This is the
 * same document the DAW stores in its chunk, so it is the authoritative
 * description of what the C++ graph currently holds (issue #300 D1/D2). */
export interface OpenAxeCoreState {
  schemaVersion: number
  blocks: {
    id: string
    kind: string
    row: number
    col: number
    bypass?: boolean
    inputTrim?: number
    outputTrim?: number
    params?: Record<string, number>
    /** Send/Return relays only (issue #566): a Send's bus, the bus a Return reads. */
    relayLink?: number
    /** A relay's interface channel code, when it has one (issue #566). */
    relayHardware?: number
    /** Set when a relay's output is muted (issue #566). */
    relayMuted?: boolean
    /** A hardware Return's delay compensation, ms (issue #566). */
    relayCompensationMs?: number
    scenes?: OpenAxeCoreScene[]
    /** With channels (issue #730, schemaVersion 3): A to D, null where never used. */
    channels?: (OpenAxeCoreChannel | null)[]
    /** Its letter, for a rig without scenes. */
    channel?: string
    model?: OpenAxeCoreAsset
    ir?: OpenAxeCoreAsset
  }[]
  edges: {
    id: string
    from: { blockId: string; port: number }
    to: { blockId: string; port: number }
  }[]
  masterLevel?: number
  masterMuted?: boolean
  /** With scenes (issue #712): each block's settings are in its own `scenes` instead. */
  activeScene?: number
  scenes?: { level?: number; name?: string }[]
}

/** A model or IR in the core's document. `path` is the asset cache's id, if the app loaded it. */
export interface OpenAxeCoreAsset {
  name?: string
  path?: string
}

export interface OpenAxeCoreChannel {
  inputTrim?: number
  outputTrim?: number
  params?: Record<string, number>
  model?: OpenAxeCoreAsset
  ir?: OpenAxeCoreAsset
}

/** One of a block's eight scenes in the core's document. */
export interface OpenAxeCoreScene {
  channel?: string
  bypass?: boolean
  inputTrim?: number
  outputTrim?: number
  reverbAlgorithm?: string
  delayModel?: string
  synthConfig?: Record<string, unknown>
  relayMuted?: boolean
  params?: Record<string, number>
}

export interface OpenAxeBlockParam {
  index: number
  name: string
  symbol: string
  min: number
  max: number
  unit: string
  value: number
}

export interface OpenAxeBlockInfo {
  ok: boolean
  id: string
  kind: string
  row: number
  col: number
  hasModel: boolean
  paramCount: number
  params: OpenAxeBlockParam[]
  meter: number
}

export interface OpenAxeBlockRecord {
  id: string
  kind: string
  row: number
  col: number
}

export interface OpenAxeJack {
  id: number | string
  port: number
}

export interface OpenAxeEdgeRecord {
  id: string
  from: OpenAxeJack
  to: OpenAxeJack
}

/** One block's peaks over the last buffer. */
export interface OpenAxeMeter {
  id: string
  value: number
  input?: number
  /** Compressor and gate: dB, 0 or below. 0 for any other block. */
  gainReduction?: number
  /** Gate only: how open it is, 0 to 1. 0 for any other block. */
  gateGain?: number
  /** Mixers only: each input's peak after its own strip. */
  inputs?: number[]
  /** Multiband compressors only: gain reduction per band, low to high, in dB. */
  bands?: number[]
}

export interface OpenAxeOk {
  ok: boolean
  error?: string
}

export interface OpenAxeOpenResult extends OpenAxeOk {
  /** What the backend actually granted, which can differ from the request. */
  sampleRate?: number
  bufferFrames?: number
  /** Device round-trip latency in frames / ms, -1 when the backend can't report it. */
  latencyFrames?: number
  latencyMs?: number
}

export interface OpenAxeIdResult extends OpenAxeOk {
  id?: string
}

export interface OpenAxeGetParamResult extends OpenAxeOk {
  value?: number
}

export interface OpenAxeLoadModelResult extends OpenAxeOk {
  result?: number
  canceled?: boolean
}

export interface OpenAxeTap {
  l: number[]
  r: number[]
  frames: number
}

export interface OpenAxeBridge {
  version(): Promise<string>
  listDevices(): Promise<OpenAxeDevice[]>
  getConfig(): Promise<OpenAxeConfig>
  open(args: {
    inputDeviceId?: number
    outputDeviceId?: number
    sampleRate?: number
    /** Requested block size; the backend may grant a different one. Pass 0 for
     * the smallest block the device supports (lowest possible round-trip -
     * a heavy NAM model can overrun it, so it is an explicit choice). */
    bufferFrames?: number
  }): Promise<OpenAxeOpenResult>
  close(): Promise<OpenAxeOk>
  start(): Promise<OpenAxeOk>
  stop(): Promise<OpenAxeOk>

  addBlock(args: {
    kind: string
    row: number
    col: number
    id?: string
    stage?: boolean
  }): Promise<OpenAxeIdResult>
  removeBlock(args: { blockId: string; stage?: boolean }): Promise<OpenAxeOk>
  moveBlock(args: {
    blockId: string
    row: number
    col: number
    stage?: boolean
  }): Promise<OpenAxeOk>
  connect(args: {
    fromId: number | string
    fromPort?: number
    toId: number | string
    toPort?: number
    id?: string
    stage?: boolean
  }): Promise<OpenAxeIdResult>
  disconnect(args: { edgeId: string; stage?: boolean }): Promise<OpenAxeOk>
  setParam(args: {
    blockId: string
    key: number | string
    value: number
    stage?: boolean
  }): Promise<OpenAxeOk>
  getParam(args: {
    blockId: string
    key: number | string
    stage?: boolean
  }): Promise<OpenAxeGetParamResult>
  blockInfo(args: { blockId: string; stage?: boolean }): Promise<OpenAxeBlockInfo>
  listBlocks(): Promise<OpenAxeBlockRecord[]>
  listEdges(): Promise<OpenAxeEdgeRecord[]>

  loadModel(args: { blockId: string; stage?: boolean }): Promise<OpenAxeLoadModelResult>
  /** `name` and `path` (here the asset cache's id) are how a saved rig refers to it. */
  loadModelJson(args: {
    blockId: string
    json: string
    stage?: boolean
    channel?: number
    name?: string
    path?: string
  }): Promise<OpenAxeLoadModelResult>
  unloadModel(args: { blockId: string; stage?: boolean; channel?: number }): Promise<OpenAxeOk>
  setReverbAlgorithm(args: {
    blockId: string
    algorithm: string
    stage?: boolean
  }): Promise<OpenAxeOk>
  setDelayModel(args: { blockId: string; model: string; stage?: boolean }): Promise<OpenAxeOk>
  /** One Mono Synth config field (#595): ordinal and value from effects/synthConfig.ts. */
  setSynthConfig(args: {
    blockId: string
    field: number
    value: number
    stage?: boolean
  }): Promise<OpenAxeOk>
  /** An FM Synth's whole patch at once: every config field and every param, by index. */
  setFmPatch(args: {
    blockId: string
    fields: number[]
    params: number[]
    stage?: boolean
  }): Promise<OpenAxeOk>
  /** Hear one operator (0..5) alone while editing; -1 ends it. Never saved. */
  setFmSolo(args: { blockId: string; op: number }): Promise<OpenAxeOk>
  /** How loud each operator of an FM Synth is, 0..1; live graph only. */
  fmOperatorLevels(args: { blockId: string }): Promise<OpenAxeOk & { levels?: number[] }>
  /** The synth's pitch-tracking readout (#595); live graph only. */
  synthTracking(args: { blockId: string }): Promise<OpenAxeSynthTracking>
  /** A press on the rig's Looper, or its release (issue #716); `command` as in engine/looper.ts. */
  looperPedal(args: { command: number; pressed: boolean; hasRelease: boolean }): Promise<OpenAxeOk>
  /** The core's OpenAxeLooperStatusField values, or null without a Looper. */
  looperStatus(): Promise<OpenAxeOk & { status: number[] | null }>
  /**
   * Saving, loading and exporting a loop (issue #717): `start` one, then `poll` until
   * it is done. The audio stays in the shell; see packages/shared's loop_files.h.
   */
  looperFile(args: OpenAxeLoopFileArgs): Promise<OpenAxeLoopFileReply>
  /** Send/Return relay link (issue #566): a Send's bus, or the bus a Return reads (0 = unlinked). */
  setRelayLink(args: { blockId: string; link: number; stage?: boolean }): Promise<OpenAxeOk>
  /** Hardware I/O of a relay (issue #566): 0 = none, 1..16 mono channel, 100 + N pair N/N+1. */
  setRelayHardware(args: { blockId: string; code: number; stage?: boolean }): Promise<OpenAxeOk>
  /** Mute a relay's output (issue #566). */
  setRelayMuted(args: { blockId: string; muted: boolean; stage?: boolean }): Promise<OpenAxeOk>
  /** A hardware Return's latency for delay compensation, ms (0 = off) - issue #566. */
  setRelayCompensation(args: { blockId: string; ms: number; stage?: boolean }): Promise<OpenAxeOk>
  /** Hardware latency ping (issue #566): probe out of `out`, record `in` (relay hardware codes). */
  relayPingStart(args: { out: number; in: number }): Promise<OpenAxeOk>
  /** `state` is the core's OPENAXE_RELAY_PING_* value. */
  relayPingPoll(): Promise<{
    ok: boolean
    state: number
    latencySamples: number
    latencyMs: number
    correlation: number
  }>

  setBypass(args: { blockId: string; bypassed: boolean; stage?: boolean }): Promise<OpenAxeOk>
  /** Per-block Input/Output trim (1 = unity). Omitted keys are left alone.
   * Not the same thing as the Amp family's `input_level`/`output_level`
   * params, which carry the loaded NAM model's dBu calibration. */
  setBlockTrim(args: {
    blockId: string
    input?: number
    output?: number
    stage?: boolean
  }): Promise<OpenAxeOk>
  /** Install a cab IR from the bytes of a WAV file, base64-encoded (binary can't
   * cross the webview bridge). The core decodes and resamples it and reports how
   * many samples it installed. */
  loadIrWav(args: {
    blockId: string
    wavBase64: string
    stage?: boolean
    channel?: number
    name?: string
    path?: string
  }): Promise<OpenAxeOk & { frames?: number }>
  unloadIr(args: { blockId: string; stage?: boolean; channel?: number }): Promise<OpenAxeOk>
  /**
   * Gapless staged switching (issue #367). stageBegin opens a second core
   * graph (built with the same calls plus `stage: true`); stageCommit
   * crossfades it live (returns `busy: true` while a previous switch is still
   * draining - retry); stageDiscard abandons it; switchActive reports a fade
   * or tail drain in flight.
   */
  stageBegin(): Promise<OpenAxeOk>
  stageCommit(args: { fadeMs?: number; drainMs?: number }): Promise<OpenAxeOk & { busy?: boolean }>
  stageDiscard(): Promise<OpenAxeOk>
  switchActive(): Promise<OpenAxeOk & { active?: boolean }>
  /** Input TRIM applied before the graph and the monitor taps, 1 = unity -
   * the native counterpart of the web engine's input GainNode. */
  setInputGain(args: { gain: number }): Promise<OpenAxeOk>
  setMasterLevel(args: { level: number }): Promise<OpenAxeOk>
  setMasterMuted(args: { muted: boolean }): Promise<OpenAxeOk>
  setTunerMuted(args: { muted: boolean }): Promise<OpenAxeOk>
  /** Multi-I/O rail port config (issue #697). Desktop only in Phase 1. */
  setRailInputConfig(args: {
    port: number
    hwCode: number
    trim: number
    muted: boolean
  }): Promise<OpenAxeOk>
  setRailOutputConfig(args: {
    port: number
    hwCode: number
    level: number
    muted: boolean
    lowLatency: boolean
  }): Promise<OpenAxeOk>
  /** Run captures at twice their rate, which loads them again: audio pauses for a moment. */
  setModelOversampling(args: { on: boolean }): Promise<OpenAxeOk>
  /** `auditionPort` 0..3 plays a DI take into that input alone (-1 = live);
   * `liveMuted` silences IN 2-4; `tunerPort` is the input the tuner tap follows. */
  setRailLiveState(args: {
    auditionPort: number
    liveMuted: boolean
    tunerPort: number
  }): Promise<OpenAxeOk>
  /**
   * Scenes (issue #712), by `op`: `enable` answers with the current scene and the
   * levels, `recall`, `setLevel` and `setLabel` take a `scene`, and `write` applies
   * block calls (`writes`, each with its `method`) to a scene that is not playing.
   */
  scenes(
    args: { op: string; stage?: boolean } & Record<string, unknown>,
  ): Promise<OpenAxeOk & { current?: number; levels?: number[]; channels?: boolean }>
  /** Core metronome (issues #700). Desktop standalone only. */
  metronome(
    args: { op: string } & Record<string, unknown>,
  ): Promise<OpenAxeOk & { enabled?: boolean; meter?: number }>
  /** Global Mixer (issues #700, #697). Desktop standalone only. */
  globalMixer(args: { op: string } & Record<string, unknown>): Promise<OpenAxeGlobalMixerReply>
  /** DI audition (issue #273) — wavBase64 is a RIFF/WAVE file, loop always true. */
  loadDIWav(args: { wavBase64: string }): Promise<OpenAxeOk & { frames?: number }>
  playDI(args: { loop?: boolean }): Promise<OpenAxeOk>
  stopDI(): Promise<OpenAxeOk>
  /** Backing-track player (issue #205), dispatched on `op` - see
   * StudioBridge::HandlePlayer. Desktop only; the plugin doesn't bind it. */
  player(args: { op: string } & Record<string, unknown>): Promise<OpenAxePlayerReply>
  /** Hardware duplex capture & optional local `nam` CLI bridge (issue #503), and the DI
   * recorder (`diStart`, `diStatus`, `diStop`). Not in the plugin. */
  capture(args: { op: string } & Record<string, unknown>): Promise<OpenAxeCaptureReply>

  meters(): Promise<OpenAxeMeter[]>
  cpuLoad(): Promise<number>
  getTap(args: { side: 'in' | 'out' | 'tuner'; frames?: number }): Promise<OpenAxeTap>
  /** Reports (and clears) a pending RtAudio stream-level error - e.g. a
   * second process forcing a mid-stream reconfiguration on a shared device.
   * `error` is null when nothing is pending. */
  takeStreamError(): Promise<{ error: string | null }>
  /** `changedScenes` (plugin only) are the scenes, from 0, that sound different because a
   * project from before channels had more settings for a block than there was room for. */
  getState(): Promise<OpenAxeOk & { state?: OpenAxeCoreState; changedScenes?: number[] }>

  /** Native MIDI input (issue #594, desktop only - the plugin's MIDI comes
   * from the host's bus). Starts the OS MIDI backend on first call and lists
   * its ports; `available` is false when the host has no MIDI stack.
   * `version` changes whenever a port is plugged in or removed. */
  midiInputs(): Promise<OpenAxeMidiInputs>
  /** The one input that feeds the synth and the UI; null = every input. */
  midiSelectInput(args: { id: string | null }): Promise<OpenAxeOk>
  /** Multi-device MIDI routing rules (PRD §6.2 I1/I2, desktop only). */
  midiSetDevices(args: OpenAxeMidiDeviceRules): Promise<OpenAxeOk>
  /** Releases any stuck synth notes on desktop MIDI outputs/synths (PRD §6.2 I6). */
  midiAllNotesOff(): Promise<OpenAxeOk>
  /** Messages received since the last poll, oldest first. Notes have already
   * reached the synth blocks natively; these are for the UI's mappings. */
  midiPoll(): Promise<OpenAxeMidiPoll>
  /**
   * The DAW's MIDI in the plugin (issue #712). `poll`: what arrived since the last
   * call, and the scene the engine last changed to because of it (`sceneChanges`
   * counts those). `map`: the pedals that change scene, also with the window closed.
   */
  hostMidi(args: { op: 'poll' }): Promise<OpenAxeHostMidi>
  hostMidi(args: { op: 'map'; mappings: OpenAxeSceneMapping[] }): Promise<OpenAxeOk>
  /** Presses the engine leaves alone, until told otherwise or the window closes. */
  hostMidi(args: { op: 'hold'; what: 'none' | 'notes' | 'all' }): Promise<OpenAxeOk>

  /** Small secret store (issue #146) backed by the OS keychain (macOS/
   * Windows) or a permission-restricted file (Linux, until Secret Service
   * is wired up) - see apps/desktop/src/secure_storage.h. Used to persist
   * the Tone3000 refresh token across app restarts, which the webview's own
   * storage can't do here: the UI server (and so the webview's origin)
   * binds a fresh ephemeral port every launch. `key` must be a plain
   * identifier ([A-Za-z0-9_-]+) - anything else is rejected. */
  secureStore(args: { key: string; value: string }): Promise<OpenAxeOk>
  /** `value` is null when nothing is stored under `key` - the ordinary
   * "never connected" case, not a failure (still `ok: true`). */
  secureLoad(args: { key: string }): Promise<OpenAxeOk & { value: string | null }>
  /** No-op success if there was nothing stored under `key`. */
  /** Route the host's input channels into the rig. Honored by the plugin
   * and desktop shells, a no-op elsewhere. Mirrors the web's channel modes
   * — see input_routing.h (plugin) and packages/shared/audio/audio.h (desktop). */
  setInputChannel(args: { mode: string }): Promise<OpenAxeOk>
  /** Route the rig's stereo output onto physical device output channels (desktop only). */
  setOutputChannel(args: { mode: string }): Promise<OpenAxeOk>

  secureDelete(args: { key: string }): Promise<OpenAxeOk>

  /**
   * Shared on-disk library (issue #300 follow-up). The webview's own
   * localStorage/IndexedDB cannot hold this: the UI server binds an ephemeral
   * port so their origin changes every launch, and WKWebView/WebView2 scope
   * website data per host application, so the desktop app and a plugin inside
   * a DAW could never see one library through them. These go to a directory
   * both shells read instead. Values are strings; callers serialize.
   */
  storageGet(args: { store: string; key: string }): Promise<OpenAxeOk & { value: string | null }>
  storagePut(args: { store: string; key: string; value: string }): Promise<OpenAxeOk>
  storageDelete(args: { store: string; key: string }): Promise<OpenAxeOk>
  storageKeys(args: { store: string }): Promise<OpenAxeOk & { keys: string[] }>
  storageValues(args: { store: string }): Promise<OpenAxeOk & { values: string[] }>
  storageClear(args: { store: string }): Promise<OpenAxeOk>

  /** Asset blobs (.nam captures, IR wavs), kept out of the record calls
   * because they are bytes rather than text. Reads normally go over HTTP
   * (`/__asset/<key>`) instead of through assetGet — see assetUrl(). */
  assetPut(args: { key: string; base64: string; type: string }): Promise<OpenAxeOk>
  assetGet(args: { key: string }): Promise<OpenAxeOk & { base64: string | null; type?: string }>
  assetDelete(args: { key: string }): Promise<OpenAxeOk>
  assetHas(args: { key: string }): Promise<OpenAxeOk & { present: boolean }>
  assetKeys(): Promise<OpenAxeOk & { keys: string[] }>
  assetStats(): Promise<OpenAxeOk & { count: number; bytes: number }>
  assetClear(): Promise<OpenAxeOk>
}

type Args = Record<string, unknown> | undefined

export interface OpenAxeMidiInputs extends OpenAxeOk {
  available: boolean
  /** libremidi's backend name ("core" for CoreMIDI, "alsa_seq", "winmm"), "" when none. */
  backend: string
  inputs: Array<{ id: string; name: string }>
  version: number
  selected: string | null
}

/** openAxe.synthTracking (#595): Hz (0 = nothing confident), confidence 0..1, note on. */
export type OpenAxeLoopFileArgs =
  | {
      op: 'start'
      task: 'save' | 'load' | 'export'
      key?: string
      name?: string
      /** For a load: what the loop holds, where that is known (issue #718). */
      bars?: number
      numerator?: number
      denominator?: number
    }
  | { op: 'poll' | 'cancel' }

export interface OpenAxeLoopFileReply {
  ok: boolean
  done?: boolean
  progress?: number
  frames?: number
  sampleRate?: number
  /** Where an export went. */
  path?: string
  reason?: string
  error?: string
}

export interface OpenAxeSynthTracking {
  ok: true
  hz: number
  confidence: number
  gate: boolean
}

export interface OpenAxeMidiDeviceRule {
  id: string
  enabled: boolean
  /** 0..15 channel filter, or null for all channels. */
  channel: number | null
  role: 'both' | 'rig' | 'synth'
}

export interface OpenAxeMidiDeviceRules {
  defaultEnabled: boolean
  devices: OpenAxeMidiDeviceRule[]
  looper: OpenAxeLooperPedal[]
}

/** A footswitch mapped to the Looper, which the shell acts on by itself (issue #716). */
export interface OpenAxeLooperPedal {
  type: 'noteon' | 'cc' | 'pc'
  channel: number
  number: number
  /** A position in engine/looper.ts's LOOPER_ACTIONS; -1 when this input's switch does something else. */
  command: number
  hasRelease: boolean
  /** One input only; any when left out. */
  input?: string
}

export interface OpenAxeHostMidi extends OpenAxeOk {
  events: number[][]
  sceneChanges: number
  scene: number
}

export interface OpenAxeSceneMapping {
  type: 'noteon' | 'cc' | 'pc'
  channel: number
  number: number
  action: 'slot' | 'nextSlot' | 'prevSlot' | 'looper'
  slot?: number
  /** For 'looper': see OpenAxeLooperPedal. */
  command?: number
  hasRelease?: boolean
}

export interface OpenAxeMidiPoll extends OpenAxeOk {
  version: number
  events: Array<{ input: string; bytes: number[]; ageMs: number }>
  /** Messages lost because the UI fell behind (cumulative). */
  dropped: number
}

export interface OpenAxePlayerReply {
  ok: boolean
  error?: string
  position?: number
  length?: number
  sampleRate?: number
  playing?: boolean
  meter?: number
  counting?: boolean
  written?: number
}

export interface OpenAxeCaptureReply {
  ok: boolean
  error?: string
  active?: boolean
  done?: boolean
  pos?: number
  total?: number
  progress?: number
  livePeak?: number
  clipCount?: number
  sampleRate?: number
  frames?: number
  inputWavBase64?: string
  outputWavBase64?: string
  analysis?: {
    delaySamples: number
    endDelaySamples: number
    clockDriftSamples: number
    driftAnchorSamples: number
    driftSpanSamples: number
    referenceDetected: boolean
    inputClippedSamples: number
    outputClippedSamples: number
    alignedLength: number
    polarityInverted: boolean
    valid: boolean
    delayMs: number
    peakCorrelation: number
    inputPeakDb: number
    outputPeakDb: number
    noiseFloorDb: number
    snrDb: number
    loudnessDb: number
  }
  available?: boolean
  /** Why the NAM CLI is unavailable (cliInfo), e.g. unsupported OS or not installed. */
  reason?: string
  command?: string
  running?: boolean
  exitCode?: number
  logTail?: string
  namJson?: string
}

class NativeBridge implements OpenAxeBridge {
  private readonly w: Record<string, unknown>

  constructor() {
    this.w = window as unknown as Record<string, unknown>
  }

  private call<T>(method: string, args?: Args): Promise<T> {
    const fn = this.w[`openAxe.${method}`] as ((a?: Args) => Promise<T>) | undefined
    if (typeof fn !== 'function') {
      return Promise.reject(new Error(`openAxe.${method} is unavailable`))
    }
    return fn(args)
  }

  version() {
    return this.call<string>('version')
  }
  listDevices() {
    return this.call<OpenAxeDevice[]>('listDevices')
  }
  getConfig() {
    return this.call<OpenAxeConfig>('getConfig')
  }
  open(args: {
    inputDeviceId?: number
    outputDeviceId?: number
    sampleRate?: number
    bufferFrames?: number
  }) {
    return this.call<OpenAxeOpenResult>('open', args)
  }
  close() {
    return this.call<OpenAxeOk>('close')
  }
  start() {
    return this.call<OpenAxeOk>('start')
  }
  stop() {
    return this.call<OpenAxeOk>('stop')
  }
  addBlock(args: { kind: string; row: number; col: number; id?: string; stage?: boolean }) {
    return this.call<OpenAxeIdResult>('addBlock', args)
  }
  removeBlock(args: { blockId: string; stage?: boolean }) {
    return this.call<OpenAxeOk>('removeBlock', args)
  }
  moveBlock(args: { blockId: string; row: number; col: number; stage?: boolean }) {
    return this.call<OpenAxeOk>('moveBlock', args)
  }
  connect(args: {
    fromId: number | string
    fromPort?: number
    toId: number | string
    toPort?: number
    id?: string
    stage?: boolean
  }) {
    return this.call<OpenAxeIdResult>('connect', args)
  }
  disconnect(args: { edgeId: string; stage?: boolean }) {
    return this.call<OpenAxeOk>('disconnect', args)
  }
  setParam(args: { blockId: string; key: number | string; value: number; stage?: boolean }) {
    return this.call<OpenAxeOk>('setParam', args)
  }
  getParam(args: { blockId: string; key: number | string; stage?: boolean }) {
    return this.call<OpenAxeGetParamResult>('getParam', args)
  }
  blockInfo(args: { blockId: string; stage?: boolean }) {
    return this.call<OpenAxeBlockInfo>('blockInfo', args)
  }
  listBlocks() {
    return this.call<OpenAxeBlockRecord[]>('listBlocks')
  }
  listEdges() {
    return this.call<OpenAxeEdgeRecord[]>('listEdges')
  }
  loadModel(args: { blockId: string; stage?: boolean }) {
    return this.call<OpenAxeLoadModelResult>('loadModel', args)
  }
  loadModelJson(args: Parameters<OpenAxeBridge['loadModelJson']>[0]) {
    return this.call<OpenAxeLoadModelResult>('loadModelJson', args)
  }
  unloadModel(args: { blockId: string; stage?: boolean; channel?: number }) {
    return this.call<OpenAxeOk>('unloadModel', args)
  }
  setReverbAlgorithm(args: { blockId: string; algorithm: string; stage?: boolean }) {
    return this.call<OpenAxeOk>('setReverbAlgorithm', args)
  }
  setDelayModel(args: { blockId: string; model: string; stage?: boolean }) {
    return this.call<OpenAxeOk>('setDelayModel', args)
  }
  setSynthConfig(args: { blockId: string; field: number; value: number; stage?: boolean }) {
    return this.call<OpenAxeOk>('setSynthConfig', args)
  }
  setFmPatch(args: { blockId: string; fields: number[]; params: number[]; stage?: boolean }) {
    return this.call<OpenAxeOk>('setFmPatch', args)
  }
  setFmSolo(args: { blockId: string; op: number }) {
    return this.call<OpenAxeOk>('setFmSolo', args)
  }
  fmOperatorLevels(args: { blockId: string }) {
    return this.call<OpenAxeOk & { levels?: number[] }>('fmOperatorLevels', args)
  }
  synthTracking(args: { blockId: string }) {
    return this.call<OpenAxeSynthTracking>('synthTracking', args)
  }
  looperPedal(args: { command: number; pressed: boolean; hasRelease: boolean }) {
    return this.call<OpenAxeOk>('looperPedal', args)
  }
  looperStatus() {
    return this.call<OpenAxeOk & { status: number[] | null }>('looperStatus')
  }
  looperFile(args: OpenAxeLoopFileArgs) {
    return this.call<OpenAxeLoopFileReply>('looperFile', args)
  }
  setRelayLink(args: { blockId: string; link: number; stage?: boolean }) {
    return this.call<OpenAxeOk>('setRelayLink', args)
  }
  setRelayHardware(args: { blockId: string; code: number; stage?: boolean }) {
    return this.call<OpenAxeOk>('setRelayHardware', args)
  }
  setRelayMuted(args: { blockId: string; muted: boolean; stage?: boolean }) {
    return this.call<OpenAxeOk>('setRelayMuted', args)
  }
  setRelayCompensation(args: { blockId: string; ms: number; stage?: boolean }) {
    return this.call<OpenAxeOk>('setRelayCompensation', args)
  }
  relayPingStart(args: { out: number; in: number }) {
    return this.call<OpenAxeOk>('relayPingStart', args)
  }
  relayPingPoll() {
    return this.call<{
      ok: boolean
      state: number
      latencySamples: number
      latencyMs: number
      correlation: number
    }>('relayPingPoll')
  }
  setBypass(args: { blockId: string; bypassed: boolean; stage?: boolean }) {
    return this.call<OpenAxeOk>('setBypass', args)
  }
  setBlockTrim(args: { blockId: string; input?: number; output?: number; stage?: boolean }) {
    return this.call<OpenAxeOk>('setBlockTrim', args)
  }
  loadIrWav(args: Parameters<OpenAxeBridge['loadIrWav']>[0]) {
    return this.call<OpenAxeOk & { frames?: number }>('loadIrWav', args)
  }
  unloadIr(args: { blockId: string; stage?: boolean; channel?: number }) {
    return this.call<OpenAxeOk>('unloadIr', args)
  }
  stageBegin() {
    return this.call<OpenAxeOk>('stageBegin')
  }
  stageCommit(args: { fadeMs?: number; drainMs?: number }) {
    return this.call<OpenAxeOk & { busy?: boolean }>('stageCommit', args)
  }
  stageDiscard() {
    return this.call<OpenAxeOk>('stageDiscard')
  }
  switchActive() {
    return this.call<OpenAxeOk & { active?: boolean }>('switchActive')
  }
  setInputGain(args: { gain: number }) {
    return this.call<OpenAxeOk>('setInputGain', args)
  }
  setMasterLevel(args: { level: number }) {
    return this.call<OpenAxeOk>('setMasterLevel', args)
  }
  setMasterMuted(args: { muted: boolean }) {
    return this.call<OpenAxeOk>('setMasterMuted', args)
  }
  setTunerMuted(args: { muted: boolean }) {
    return this.call<OpenAxeOk>('setTunerMuted', args)
  }
  setRailInputConfig(args: { port: number; hwCode: number; trim: number; muted: boolean }) {
    return this.call<OpenAxeOk>('setRailInputConfig', args)
  }
  setRailOutputConfig(args: {
    port: number
    hwCode: number
    level: number
    muted: boolean
    lowLatency: boolean
  }) {
    return this.call<OpenAxeOk>('setRailOutputConfig', args)
  }
  setModelOversampling(args: { on: boolean }) {
    return this.call<OpenAxeOk>('setModelOversampling', args)
  }
  setRailLiveState(args: { auditionPort: number; liveMuted: boolean; tunerPort: number }) {
    return this.call<OpenAxeOk>('setRailLiveState', args)
  }
  scenes(args: { op: string; stage?: boolean } & Record<string, unknown>) {
    return this.call<OpenAxeOk & { current?: number; levels?: number[]; channels?: boolean }>(
      'scenes',
      args,
    )
  }
  metronome(args: { op: string } & Record<string, unknown>) {
    return this.call<OpenAxeOk & { enabled?: boolean; meter?: number }>('metronome', args)
  }
  globalMixer(args: { op: string } & Record<string, unknown>) {
    return this.call<OpenAxeGlobalMixerReply>('globalMixer', args)
  }
  loadDIWav(args: { wavBase64: string }) {
    return this.call<OpenAxeOk & { frames?: number }>('loadDIWav', args)
  }
  playDI(args: { loop?: boolean }) {
    return this.call<OpenAxeOk>('playDI', args)
  }
  stopDI() {
    return this.call<OpenAxeOk>('stopDI')
  }
  player(args: { op: string } & Record<string, unknown>) {
    return this.call<OpenAxePlayerReply>('player', args)
  }
  capture(args: { op: string } & Record<string, unknown>) {
    return this.call<OpenAxeCaptureReply>('capture', args)
  }
  meters() {
    return this.call<OpenAxeMeter[]>('meters')
  }
  cpuLoad() {
    return this.call<number>('cpuLoad')
  }
  getTap(args: { side: 'in' | 'out' | 'tuner'; frames?: number }) {
    return this.call<OpenAxeTap>('getTap', args)
  }
  takeStreamError() {
    return this.call<{ error: string | null }>('takeStreamError')
  }
  midiInputs() {
    return this.call<OpenAxeMidiInputs>('midiInputs')
  }
  midiSelectInput(args: { id: string | null }) {
    return this.call<OpenAxeOk>('midiSelectInput', args)
  }
  midiSetDevices(args: OpenAxeMidiDeviceRules) {
    return this.call<OpenAxeOk>('midiSetDevices', {
      defaultEnabled: args.defaultEnabled,
      devices: args.devices,
      looper: args.looper,
    })
  }
  midiAllNotesOff() {
    return this.call<OpenAxeOk>('midiAllNotesOff')
  }
  midiPoll() {
    return this.call<OpenAxeMidiPoll>('midiPoll')
  }
  hostMidi(
    args:
      | { op: 'poll' }
      | { op: 'map'; mappings: OpenAxeSceneMapping[] }
      | { op: 'hold'; what: 'none' | 'notes' | 'all' },
  ): Promise<OpenAxeHostMidi> {
    return this.call<OpenAxeHostMidi>('hostMidi', args)
  }
  /** The core's current rig. Only the plugin implements this today — the
   * desktop shell's own state lives in the same graph but the app there
   * restores from its stores as before. */
  getState() {
    return this.call<OpenAxeOk & { state?: OpenAxeCoreState; changedScenes?: number[] }>('getState')
  }
  secureStore(args: { key: string; value: string }) {
    return this.call<OpenAxeOk>('secureStore', args)
  }
  secureLoad(args: { key: string }) {
    return this.call<OpenAxeOk & { value: string | null }>('secureLoad', args)
  }
  setInputChannel(args: { mode: string }) {
    return this.call<OpenAxeOk>('setInputChannel', args)
  }
  setOutputChannel(args: { mode: string }) {
    return this.call<OpenAxeOk>('setOutputChannel', args)
  }
  secureDelete(args: { key: string }) {
    return this.call<OpenAxeOk>('secureDelete', args)
  }
  storageGet(args: { store: string; key: string }) {
    return this.call<OpenAxeOk & { value: string | null }>('storageGet', args)
  }
  storagePut(args: { store: string; key: string; value: string }) {
    return this.call<OpenAxeOk>('storagePut', args)
  }
  storageDelete(args: { store: string; key: string }) {
    return this.call<OpenAxeOk>('storageDelete', args)
  }
  storageKeys(args: { store: string }) {
    return this.call<OpenAxeOk & { keys: string[] }>('storageKeys', args)
  }
  storageValues(args: { store: string }) {
    return this.call<OpenAxeOk & { values: string[] }>('storageValues', args)
  }
  storageClear(args: { store: string }) {
    return this.call<OpenAxeOk>('storageClear', args)
  }
  assetPut(args: { key: string; base64: string; type: string }) {
    return this.call<OpenAxeOk>('assetPut', args)
  }
  assetGet(args: { key: string }) {
    return this.call<OpenAxeOk & { base64: string | null; type?: string }>('assetGet', args)
  }
  assetDelete(args: { key: string }) {
    return this.call<OpenAxeOk>('assetDelete', args)
  }
  assetHas(args: { key: string }) {
    return this.call<OpenAxeOk & { present: boolean }>('assetHas', args)
  }
  assetKeys() {
    return this.call<OpenAxeOk & { keys: string[] }>('assetKeys')
  }
  assetStats() {
    return this.call<OpenAxeOk & { count: number; bytes: number }>('assetStats')
  }
  assetClear() {
    return this.call<OpenAxeOk>('assetClear')
  }
}

/**
 * A view of an OpenAxeBridge that targets the staged graph under
 * construction (issue #367): every call carrying an args object gets
 * `stage: true` merged in, so the same NativeBlock code that drives the live
 * graph builds the staged one. Argless calls (meters, stage lifecycle, ...)
 * pass through untouched.
 */
export function stagedBridgeView(bridge: OpenAxeBridge): OpenAxeBridge {
  return new Proxy(bridge, {
    get(target, prop, receiver) {
      const value = Reflect.get(target, prop, receiver) as unknown
      if (typeof value !== 'function') return value
      return (args?: Record<string, unknown>) => {
        const fn = value as (a?: Record<string, unknown>) => unknown
        if (args !== null && typeof args === 'object') {
          return fn.call(target, { ...args, stage: true })
        }
        return fn.call(target, args)
      }
    },
  }) as OpenAxeBridge
}

/**
 * Which native shell (if any) is hosting the React app.
 *
 * `getOpenAxe() !== null` only answers "is there a bridge?", which was enough
 * while the only bridge was the desktop shell. The VST3/CLAP/AU plugin also
 * has a bridge but does NOT own the audio device - the DAW does - so treating
 * it as "desktop" put device pickers, buffer-size controls and a power gate in
 * front of a user whose host already decided all three (issue #300 E1).
 *
 * The plugin publishes `window.openAxe.shell` from its injected bridge
 * polyfill, so this resolves synchronously at module scope, the same way
 * `isNativeShell` does - no awaiting getConfig() before the first render. So
 * does the Android app ('mobile', issue #561), which owns its audio device like
 * desktop. The desktop shell binds its handlers natively and injects no
 * polyfill, so an absent tag means desktop.
 */
export type ShellKind = 'web' | 'desktop' | 'plugin' | 'mobile'

export function getShellKind(): ShellKind {
  if (getOpenAxe() === null) return 'web'
  const w = window as unknown as { openAxe?: { shell?: unknown } }
  const shell = w.openAxe?.shell
  return shell === 'plugin' || shell === 'mobile' ? shell : 'desktop'
}

/**
 * True when this shell is responsible for opening and configuring the audio
 * device. False in a plugin, where the host owns sample rate, buffer size and
 * device selection, and false on the web, where the browser does.
 *
 * This - not "is there a bridge?" - is what audio-device UI should branch on.
 */
export function shellOwnsAudioDevice(): boolean {
  const shell = getShellKind()
  return shell === 'desktop' || shell === 'mobile'
}

export function getOpenAxe(): OpenAxeBridge | null {
  // Not just the browser/webview-vs-native check this already was: some
  // unit tests run in a plain Node environment with no `window` global at
  // all (no @vitest-environment jsdom directive) - calling code that's
  // unconditionally reachable outside a component (e.g. client.ts's
  // setTokens/clearTokens) must not throw there either.
  if (typeof window === 'undefined') return null
  const w = window as unknown as Record<string, unknown>
  if (typeof w['openAxe.version'] !== 'function') return null
  return new NativeBridge()
}
