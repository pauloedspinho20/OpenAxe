import { isSynthKind } from '../effects/synthConfig'
import type { BlockKind, EffectParams } from './blocks/Block'
import type { Jack } from './gridConfig'
import {
  canConnect,
  canMoveTo,
  type ConnectResult as ValidatableConnectResult,
  type ValidatableBlock,
} from './graphValidation'
import type { GraphRigControls } from './bindGraphRig'
import { RigWorkletNode, type GlobalMixerPeaks, type SynthTracking } from './RigWorkletNode'
import { messageAgeMs, scheduleOffsetFrames, setSynthMidiSink } from '../midi/synthMidi'
import { RigBlock } from './RigBlock'
import {
  fadeOutLooper,
  LOOPER_ACTIONS,
  parseLooperStatus,
  type LooperPedal,
  type LooperRig,
  type LooperStatus,
} from './looper'
import { PressClock } from './pressClock'
import { setLooperRig } from '../midi/looperPedal'
import { StagedRig } from './StagedRig'
import { openWorkletScenes, SceneWriter, WorkletScenes } from './SceneWriter'
import { NativeAnalyser, peakSineSource } from '../native/NativeAnalyser'
import type { PresetBlock, PresetRig, StageCapableRig, StagedPresetRig } from '../presets/types'
import type { RelayPingStatus } from './relayPing'
import { LOOP_TRANSFER, WebLoopFiles, type LoopFiles } from '../looper/loopFiles'

/** The meters are polled for this long after the last time one was read. */
const METER_IDLE_MS = 1000

export { GRID_ROWS, GRID_COLS, IN_RAIL, OUT_RAIL, jack, type Jack } from './gridConfig'

export interface BlockEntry {
  readonly block: PresetBlock
  row: number
  col: number
}

export interface Edge {
  readonly from: Jack
  readonly to: Jack
}

export type ConnectResult = { ok: true; id: string } | { ok: false; reason: string }

/**
 * The web rig: a thin driver over the single rig `AudioWorkletProcessor`
 * (issue #55). It owns one `RigWorkletNode`, which in turn owns one
 * openaxe_core module and one openaxe_graph holding the whole rig - every
 * block kind, connection, param, trim, bypass, model/IR and the master bus
 * live in the core. This class is the Web Audio path's analogue of the
 * desktop's NativeGraphRig: it keeps the same block/edge bookkeeping and UI
 * validation (`canConnect`/`canMoveTo` from graphValidation.ts), then forwards
 * every mutation to the worklet's message port, which serialises it against
 * process() on the audio thread.
 *
 * The web audio path therefore contains no signal routing: no `connect()`
 * between DSP nodes, no mixer/master GainNodes, no wet/dry staging.
 * The only Web Audio the rig owns is the single worklet node feeding the
 * graph's IN rail from the mic and carrying the graph's OUT rail to the
 * destination. Per-block meters come from `openaxe_get_meter` (output) and
 * `openaxe_get_input_meter` (post-trim input), polled here and each
 * presented through a Web-Audio-free `NativeAnalyser` facade fed a sine scaled
 * to each block's real peak - identical to the desktop path.
 */
export class GraphRig implements GraphRigControls, PresetRig, StageCapableRig, LooperRig {
  private readonly worklet: RigWorkletNode
  private readonly context: AudioContext
  private readonly blocks = new Map<string, { block: RigBlock; row: number; col: number }>()
  private readonly edges = new Map<string, Edge>()
  private readonly analysers = new Map<string, NativeAnalyser>()
  private readonly inputAnalysers = new Map<string, NativeAnalyser>()
  private readonly peaks = new Map<string, number>()
  private lastMeterRead = -Infinity
  private readonly inputPeaks = new Map<string, number>()
  private readonly mixerInputPeaks = new Map<string, readonly number[]>()
  private readonly mixerInputAnalysers = new Map<string, NativeAnalyser>()
  private readonly gainReductions = new Map<string, number>()
  private readonly bandReductions = new Map<string, readonly number[]>()
  private readonly gateGains = new Map<string, number>()
  private inputSource: AudioNode | null = null
  private hardwareInput: AudioNode | null = null
  private hardwareOutput: AudioNode | null = null
  /** The engine's scenes (issue #712); null when they are off. */
  scenes: SceneWriter | null = null
  private disposed = false
  private nextId = 0
  private pollTimer: ReturnType<typeof setInterval> | null = null
  /** Undoes this rig's registration as the synth MIDI sink (#593). */
  private unregisterSynthMidi: () => void = () => {}
  private unregisterLooper: () => void = () => {}
  private readonly pressClock: PressClock

  private constructor(context: AudioContext, worklet: RigWorkletNode) {
    this.context = context
    this.worklet = worklet
    this.pressClock = new PressClock(context)
  }

  /** `channels`: whether the rig it will hold has them (issue #730). */
  static async create(context: AudioContext, channels = false): Promise<GraphRig> {
    const worklet = await RigWorkletNode.create(context)
    const rig = new GraphRig(context, worklet)
    rig.scenes = await openWorkletScenes(worklet, false, channels)
    rig.startMeterPolling()
    rig.unregisterSynthMidi = setSynthMidiSink((data, timeStamp) => {
      const age = messageAgeMs(timeStamp, performance.now())
      worklet.synthMidi(data, scheduleOffsetFrames(age, context.sampleRate))
    })
    rig.unregisterLooper = setLooperRig(rig)
    return rig
  }

  get audioContext(): AudioContext {
    return this.context
  }

  /** The rig's single output - the worklet node carrying the core graph's OUT rail. Connect this to your output chain / AudioContext.destination. */
  /** The backing-track player op channel (issue #205) - see RigWorkletNode.player. */
  get playerPort(): Pick<RigWorkletNode, 'player'> {
    return this.worklet
  }

  get outputNode(): AudioNode {
    return this.worklet.node
  }

  private genId(prefix: string): string {
    this.nextId += 1
    return `${prefix}-${this.nextId}`
  }

  private startMeterPolling(): void {
    this.pollTimer = setInterval(() => {
      // Nothing on screen shows a meter: leave the audio thread alone.
      if (performance.now() - this.lastMeterRead > METER_IDLE_MS) {
        if (this.lastMeterRead !== -Infinity) this.forgetMeters()
        return
      }
      void this.worklet
        .meters()
        .then((meters) => {
          for (const [id, peak] of Object.entries(meters.peaks)) this.peaks.set(id, peak)
          for (const [id, peak] of Object.entries(meters.inputPeaks)) this.inputPeaks.set(id, peak)
          for (const [id, peaks] of Object.entries(meters.mixerInputPeaks))
            this.mixerInputPeaks.set(id, peaks)
          for (const [id, db] of Object.entries(meters.gainReductions))
            this.gainReductions.set(id, db)
          for (const [id, bands] of Object.entries(meters.bandReductions))
            this.bandReductions.set(id, bands)
          for (const [id, gain] of Object.entries(meters.gateGains)) this.gateGains.set(id, gain)
        })
        .catch(() => {})
    }, 50)
  }

  /** So that the next reader starts from silence, not from an old peak. */
  private forgetMeters(): void {
    this.lastMeterRead = -Infinity
    this.peaks.clear()
    this.inputPeaks.clear()
    this.mixerInputPeaks.clear()
    this.gainReductions.clear()
    this.bandReductions.clear()
    this.gateGains.clear()
  }

  /** A meter's current value. Reading one is what keeps the polling going. */
  private readMeter<T>(values: ReadonlyMap<string, T>, id: string): T | undefined {
    this.lastMeterRead = performance.now()
    return values.get(id)
  }

  // ── Blocks ──────────────────────────────────────────────────────────────

  async addBlock(kind: BlockKind, row: number, col: number, id?: string): Promise<string> {
    const blockId = id ?? this.genId('block')
    await this.worklet.addBlock(blockId, kind, row, col)
    const block = new RigBlock(this.worklet, blockId, kind)
    block.assets.addressed = this.scenes?.hasChannels(kind) ?? false
    this.blocks.set(blockId, { block, row, col })
    return blockId
  }

  /** A synth block's pitch-tracking readout (#595), polled by its panel while open. */
  getSynthTracking(id: string): Promise<SynthTracking | null> {
    if (!isSynthKind(this.blocks.get(id)?.block.kind)) return Promise.resolve(null)
    return this.worklet.synthTracking(id)
  }

  /** How loud each operator of an FM Synth is, 0..1, polled by its editor while open. */
  getFmOperatorLevels(id: string): Promise<number[] | null> {
    if (this.blocks.get(id)?.block.kind !== 'fm-synth') return Promise.resolve(null)
    return this.worklet.fmOperatorLevels(id)
  }

  /** Hear one operator (0..5) alone while editing; -1 ends it. Never saved. */
  setFmSolo(id: string, op: number): void {
    if (this.blocks.get(id)?.block.kind === 'fm-synth') this.worklet.setFmSolo(id, op)
  }

  looperPedal({ action, pressed, hasRelease, timeStamp }: LooperPedal): void {
    const frame = timeStamp === undefined ? undefined : this.pressClock.frameOf(timeStamp)
    this.worklet.looperPedal(LOOPER_ACTIONS.indexOf(action), pressed, hasRelease, frame)
  }

  async getLooperStatus(): Promise<LooperStatus | null> {
    this.pressClock.sample()
    return parseLooperStatus(await this.worklet.looperStatus(), this.context.sampleRate)
  }

  /** Saving and loading the loop (#717). */
  get loopFiles(): LoopFiles {
    return new WebLoopFiles({
      sampleRate: this.context.sampleRate,
      transfer: (op, offset = 0, frames = 0, audio) =>
        this.worklet.loopTransfer(LOOP_TRANSFER[op], offset, frames, audio),
    })
  }

  /** A synth block's config field (#592; see RigWorkletNode.setSynthConfig). */
  setSynthConfig(id: string, field: number, value: number): void {
    if (!isSynthKind(this.blocks.get(id)?.block.kind)) return
    this.worklet.setSynthConfig(id, field, value)
  }

  async removeBlock(id: string): Promise<void> {
    const entry = this.blocks.get(id)
    if (!entry) return
    for (const [edgeId, edge] of [...this.edges]) {
      if (edge.from.blockId === id || edge.to.blockId === id) this.edges.delete(edgeId)
    }
    this.analysers.delete(id)
    this.inputAnalysers.delete(id)
    this.peaks.delete(id)
    this.inputPeaks.delete(id)
    this.gainReductions.delete(id)
    this.bandReductions.delete(id)
    this.mixerInputPeaks.delete(id)
    for (const key of [...this.mixerInputAnalysers.keys()]) {
      if (key.startsWith(`${id}:`)) this.mixerInputAnalysers.delete(key)
    }
    this.gateGains.delete(id)
    this.blocks.delete(id)
    this.scenes?.forget(id)
    if (entry.block.kind === 'looper') await fadeOutLooper(this)
    await this.worklet.removeBlock(id)
  }

  moveBlock(id: string, row: number, col: number): ValidatableConnectResult {
    const entry = this.blocks.get(id)
    if (!entry) return { ok: false, reason: 'Unknown block' }
    const move = canMoveTo(this.validatableBlocks(), this.edges.values(), id, col)
    if (!move.ok) return move
    entry.row = row
    entry.col = col
    void this.worklet.moveBlock(id, row, col)
    return { ok: true }
  }

  getBlock(id: string): PresetBlock | null {
    return this.blocks.get(id)?.block ?? null
  }

  /** Drive a block's meter facade to a peak level (0..1). Safe to call often. */
  updateMeter(id: string, peak: number): void {
    this.peaks.set(id, peak)
  }

  /** Drive a mixer's per-input meters (peaks by input index). Safe to call often. */
  updateMixerInputMeters(id: string, peaks: readonly number[]): void {
    this.mixerInputPeaks.set(id, peaks)
  }

  /** A live meter tap for one mixer input, after its strip. Null for any other block. */
  getMixerInputAnalyser(id: string, input: number): AnalyserNode | null {
    if (this.blocks.get(id)?.block.kind !== 'mixer') return null
    const key = `${id}:${input}`
    let cached = this.mixerInputAnalysers.get(key)
    if (!cached) {
      cached = new NativeAnalyser({
        fftSize: 256,
        sampleRate: this.context.sampleRate,
        read: peakSineSource(
          256,
          this.context.sampleRate,
          () => this.readMeter(this.mixerInputPeaks, id)?.[input] ?? 0,
        ),
      })
      this.mixerInputAnalysers.set(key, cached)
    }
    return cached as unknown as AnalyserNode
  }

  /** Drive a block's input-meter facade to a peak level (0..1). Safe to call often. */
  updateInputMeter(id: string, peak: number): void {
    this.inputPeaks.set(id, peak)
  }

  // ── Real-time analyser tap ──────────────────────────────────────────────

  /** Turn a block's analysis tap on or off. Leave it off unless a view is showing it. */
  setBlockTap(id: string, enabled: boolean): void {
    if (this.blocks.has(id)) this.worklet.setBlockTap(id, enabled)
  }

  /** Latest mono input/output samples of a block, or null while the tap is off or filling. */
  readBlockSamples(
    id: string,
    count: number,
  ): Promise<{ in: Float32Array; out: Float32Array } | null> {
    return this.blocks.has(id) ? this.worklet.blockSamples(id, count) : Promise.resolve(null)
  }

  /** Turn the master-bus tap on or off (pre-mute, so it still reads while muted). */
  setMasterTap(enabled: boolean): void {
    this.worklet.setMasterTap(enabled)
  }

  readMasterSamples(count: number): Promise<Float32Array | null> {
    return this.worklet.masterSamples(count)
  }

  /** Sample rate the tapped samples are at. */
  analysisSampleRate(): number {
    return this.context.sampleRate
  }

  /** Current gain reduction in dB (≤0) for a block, 0 if unknown/not a dynamics block. */
  /** A multiband compressor's reduction per band, low to high, in dB (0 or below). */
  getBandGainReductions(id: string): readonly number[] {
    return this.readMeter(this.bandReductions, id) ?? []
  }

  getGainReduction(id: string): number {
    return this.readMeter(this.gainReductions, id) ?? 0
  }

  /** Current gate openness 0..1 (1 = open) for a gate block, 0 if unknown/not a gate. */
  getGateGain(id: string): number {
    return this.readMeter(this.gateGains, id) ?? 0
  }

  /** Update helpers for tests / NativeGraphRig path. */
  updateGainReduction(id: string, grDb: number): void {
    this.gainReductions.set(id, grDb)
  }
  updateGateGain(id: string, gain: number): void {
    this.gateGains.set(id, gain)
  }

  /**
   * A live meter tap for this block's output: a Web-Audio-free `NativeAnalyser`
   * fed a sine whose amplitude tracks the block's real core peak
   * (`openaxe_get_meter`, polled via updateMeter). Cast to `AnalyserNode` at
   * the boundary because the shared meter widgets consume the narrow
   * getByteTimeDomainData surface - the same cast the desktop engine applies to
   * its NativeAnalyser, so web and desktop present the same type. Null for an
   * unknown block.
   */
  getBlockAnalyser(id: string): AnalyserNode | null {
    const entry = this.blocks.get(id)
    if (!entry) return null
    let cached = this.analysers.get(id)
    if (!cached) {
      cached = new NativeAnalyser({
        fftSize: 256,
        sampleRate: this.context.sampleRate,
        read: peakSineSource(
          256,
          this.context.sampleRate,
          () => this.readMeter(this.peaks, id) ?? 0,
        ),
      })
      this.analysers.set(id, cached)
    }
    return cached as unknown as AnalyserNode
  }

  /**
   * A live meter tap for this block's input (post input trim) - the IN half
   * of the inspector's IN/OUT pair. Same NativeAnalyser facade as
   * getBlockAnalyser, fed by the core's input peak
   * (`openaxe_get_input_meter`). Null for an unknown block.
   */
  getBlockInputAnalyser(id: string): AnalyserNode | null {
    const entry = this.blocks.get(id)
    if (!entry) return null
    let cached = this.inputAnalysers.get(id)
    if (!cached) {
      cached = new NativeAnalyser({
        fftSize: 256,
        sampleRate: this.context.sampleRate,
        read: peakSineSource(
          256,
          this.context.sampleRate,
          () => this.readMeter(this.inputPeaks, id) ?? 0,
        ),
      })
      this.inputAnalysers.set(id, cached)
    }
    return cached as unknown as AnalyserNode
  }

  getBlockPosition(id: string): { row: number; col: number } | null {
    const entry = this.blocks.get(id)
    return entry ? { row: entry.row, col: entry.col } : null
  }

  setBlockParams(id: string, params: EffectParams): void {
    this.blocks.get(id)?.block.setParams(params)
  }

  listBlockIds(): string[] {
    return [...this.blocks.keys()]
  }

  listEdgeIds(): string[] {
    return [...this.edges.keys()]
  }

  getEdge(id: string): Edge | null {
    return this.edges.get(id) ?? null
  }

  countActiveHeavyBlocks(): number {
    let count = 0
    for (const { block } of this.blocks.values()) {
      if (block.getLoadedModel() != null) count++
      if (block.getLoadedIr() != null) count++
    }
    return count
  }

  // ── Wiring ──────────────────────────────────────────────────────────────

  private validatableBlocks(): Map<string, ValidatableBlock> {
    const map = new Map<string, ValidatableBlock>()
    for (const [id, entry] of this.blocks) {
      map.set(id, { id, kind: entry.block.kind, col: entry.col })
    }
    return map
  }

  connect(from: Jack, to: Jack, id?: string): ConnectResult {
    const result = canConnect(this.validatableBlocks(), this.edges.values(), from, to)
    if (!result.ok) return result

    const edgeId = id ?? this.genId('edge')
    this.edges.set(edgeId, { from, to })
    // The worklet re-validates against the core's graph_validation rules; a
    // rejected edge is dropped locally so the UI can't believe it exists.
    void this.worklet.connect(from, to, edgeId).then((r) => {
      if (!r.ok) this.edges.delete(edgeId)
    })
    return { ok: true, id: edgeId }
  }

  disconnect(edgeId: string): void {
    this.edges.delete(edgeId)
    void this.worklet.disconnect(edgeId)
  }

  // ── External input / output (mic) ───────────────────────────────────────

  /** Feed an external source (e.g. the mic trim node) into the rig worklet's input, which is the graph's IN rail. */
  connectInput(source: AudioNode): void {
    this.disconnectInput()
    this.inputSource = source
    source.connect(this.worklet.node)
  }

  disconnectInput(): void {
    if (!this.inputSource) return
    try {
      this.inputSource.disconnect(this.worklet.node)
    } catch {
      // Already disconnected - fine.
    }
    this.inputSource = null
  }

  // ── Audio interface (hardware Send/Return relays, issue #566) ──────────

  /**
   * Feed the interface's raw channels (an unrouted, untrimmed multichannel
   * source) to hardware Returns, or `null` to stop. The worklet's second input
   * takes them, channel for channel.
   */
  connectHardwareInput(source: AudioNode | null): void {
    if (source === this.hardwareInput) return
    if (this.hardwareInput) {
      try {
        this.hardwareInput.disconnect(this.worklet.node, 0, 1)
      } catch {
        // Already disconnected - fine.
      }
    }
    this.hardwareInput = source
    source?.connect(this.worklet.node, 0, 1)
  }

  /**
   * Play hardware Sends into `destination` (channel N of the worklet's
   * 16-channel second output is interface output N), or `null` to stop.
   */
  connectHardwareOutput(destination: AudioNode | null): void {
    if (destination === this.hardwareOutput) return
    if (this.hardwareOutput) {
      try {
        this.worklet.node.disconnect(this.hardwareOutput, 1)
      } catch {
        // Already disconnected - fine.
      }
    }
    this.hardwareOutput = destination
    if (destination) this.worklet.node.connect(destination, 1)
  }

  /** Hardware latency ping (issue #566) - see engine/relayPing.ts. */
  startRelayPing(outCode: number, inCode: number): Promise<boolean> {
    return this.worklet.startRelayPing(outCode, inCode)
  }

  pollRelayPing(): Promise<RelayPingStatus> {
    return this.worklet.pollRelayPing()
  }

  // ── Master bus (forwarded to the core through the worklet) ──────────────

  setMasterLevel(level: number): void {
    this.worklet.setMasterLevel(level)
  }

  setMasterMuted(muted: boolean): void {
    this.worklet.setMasterMuted(muted)
  }

  setTunerMuted(muted: boolean): void {
    this.worklet.setTunerMuted(muted)
  }

  // ── Multi-I/O rail ports (#697), Core Metronome & Global Mixer (#700) ──

  setRailInputConfig(port: number, hwCode: number, trim: number, muted: boolean): void {
    this.worklet.setRailInputConfig(port, hwCode, trim, muted)
  }

  setRailOutputConfig(
    port: number,
    hwCode: number,
    level: number,
    muted: boolean,
    lowLatency: boolean,
  ): void {
    this.worklet.setRailOutputConfig(port, hwCode, level, muted, lowLatency)
  }

  setModelOversampling(on: boolean): void {
    this.worklet.setModelOversampling(on)
  }

  setRailLiveState(auditionPort: number, liveMuted: boolean): void {
    this.worklet.setRailLiveState(auditionPort, liveMuted)
  }

  setMetronomeEnabled(enabled: boolean): void {
    this.worklet.metronomeSend('setEnabled', { enabled })
  }

  setMetronomeBpm(bpm: number): void {
    this.worklet.metronomeSend('setBpm', { bpm })
  }

  setMetronomeTimeSignature(numerator: number, denominator: number): void {
    this.worklet.metronomeSend('setTimeSignature', { numerator, denominator })
  }

  setMetronomeVolume(volume: number): void {
    this.worklet.metronomeSend('setVolume', { volume })
  }

  setGlobalMixerChannelLevel(channel: number, level: number): void {
    this.worklet.globalMixerSend('setChannelLevel', { channel, level })
  }

  setGlobalMixerChannelPan(channel: number, pan: number): void {
    this.worklet.globalMixerSend('setChannelPan', { channel, pan })
  }

  setGlobalMixerChannelMute(channel: number, muted: boolean): void {
    this.worklet.globalMixerSend('setChannelMute', { channel, muted })
  }

  setGlobalMixerChannelSolo(channel: number, solo: boolean): void {
    this.worklet.globalMixerSend('setChannelSolo', { channel, solo })
  }

  setGlobalMixerChannelOutputPort(channel: number, port: number): void {
    this.worklet.globalMixerSend('setChannelOutputPort', { channel, port })
  }

  setGlobalMixerMasterLevel(level: number): void {
    this.worklet.globalMixerSend('setMasterLevel', { level })
  }

  setGlobalMixerMasterMute(muted: boolean): void {
    this.worklet.globalMixerSend('setMasterMute', { muted })
  }

  setGlobalMixerLimiter(enabled: boolean): void {
    this.worklet.globalMixerSend('setLimiter', { enabled })
  }

  resetGlobalMixer(): void {
    this.worklet.globalMixerSend('reset')
  }

  getGlobalMixerMeters(): Promise<GlobalMixerPeaks | null> {
    return this.worklet.globalMixerMeters()
  }

  // ── Gapless staged switching (issue #367) ───────────────────────────

  /**
   * Open a staged graph for the next rig. Built with StagedRig (same block
   * ids, same preset data), made live by StagedRig.commit's crossfade, then
   * handed back here via adoptStage. Throws when the WASM predates staged
   * switching - the caller falls back to teardown-and-rebuild.
   */
  async beginStage(): Promise<StagedPresetRig> {
    return StagedRig.begin(this.worklet)
  }

  /**
   * Take over a successfully committed staged rig: the live core graph IS
   * the staged engine now, so the bookkeeping swaps wholesale. Live facades
   * are rebuilt around the same js ids (the staged ones still point at the
   * consumed staged graph) with their already-live state carried over
   * silently; meter/analyser caches for vanished ids are pruned.
   */
  adoptStage(staged: StagedPresetRig): void {
    const { blocks, edges } = staged.takeEntries()
    // The live graph is the staged one now, with or without scenes.
    this.scenes = null
    if (staged.scenes) {
      this.scenes = new SceneWriter(new WorkletScenes(this.worklet, false))
      this.scenes.adopt(staged.scenes)
    }
    const seen = new Set<string>()
    for (const [id, entry] of blocks) {
      seen.add(id)
      const snapshot = entry.block.snapshotBlockState?.()
      const live = new RigBlock(this.worklet, id, entry.kind)
      if (snapshot) live.restoreBlockState?.(snapshot)
      this.blocks.set(id, { block: live, row: entry.row, col: entry.col })
    }
    for (const id of [...this.blocks.keys()]) {
      if (!seen.has(id)) {
        this.blocks.delete(id)
        this.analysers.delete(id)
        this.inputAnalysers.delete(id)
        this.peaks.delete(id)
        this.inputPeaks.delete(id)
        this.gainReductions.delete(id)
        this.bandReductions.delete(id)
        this.gateGains.delete(id)
      }
    }
    this.edges.clear()
    for (const [id, edge] of edges) {
      this.edges.set(id, { from: edge.from, to: edge.to })
    }
  }

  async dispose(): Promise<void> {
    if (this.disposed) return
    this.disposed = true
    this.unregisterSynthMidi()
    this.unregisterLooper()
    if (this.pollTimer !== null) clearInterval(this.pollTimer)
    this.pollTimer = null
    this.disconnectInput()
    this.connectHardwareInput(null)
    this.connectHardwareOutput(null)
    this.edges.clear()
    this.blocks.clear()
    this.analysers.clear()
    this.inputAnalysers.clear()
    this.peaks.clear()
    this.inputPeaks.clear()
    this.mixerInputPeaks.clear()
    this.mixerInputAnalysers.clear()
    this.gainReductions.clear()
    this.bandReductions.clear()
    this.gateGains.clear()
    await this.worklet.dispose()
  }
}
