import type { FmPatch } from '../effects/fmPatch'
import { hasChannelsKind } from '../presets/channels'
import { defaultParams, ownParams, PRESET_SCENE_COUNT } from '../presets/scenes'
import type { SceneBlockSettings } from '../presets/types'
import type { BlockKind, EffectParams } from './blocks/Block'
import { RigBlock } from './RigBlock'
import type { RigBlockPort, RigModelInfo, RigWorkletNode } from './RigWorkletNode'

export type SceneWrite = { type: string; block: string } & Record<string, unknown>

const unsupported = () => Promise.reject(new Error('scenes share their models and IRs'))

/** Collects a block's writes instead of sending them, to go out as one message. */
class CollectingPort implements RigBlockPort {
  readonly writes: SceneWrite[] = []

  setParam(block: string, key: string, value: number): void {
    this.writes.push({ type: 'setParam', block, key, value })
  }
  setBypass(block: string, bypassed: boolean): void {
    this.writes.push({ type: 'setBypass', block, bypassed })
  }
  setReverbAlgorithm(block: string, algorithm: string): void {
    this.writes.push({ type: 'setReverbAlgorithm', block, algorithm })
  }
  setSynthConfig(block: string, field: number, value: number): void {
    this.writes.push({ type: 'setSynthConfig', block, field, value })
  }
  setFmPatch(block: string, patch: FmPatch): void {
    this.writes.push({ type: 'setFmPatch', block, ...patch })
  }
  setRelayMuted(block: string, muted: boolean): void {
    this.writes.push({ type: 'setRelayMuted', block, muted })
  }
  setTrim(block: string, input?: number, output?: number): void {
    this.writes.push({ type: 'setTrim', block, input, output })
  }
  // Shared by all scenes, and never part of a scene's own params.
  setRelayLink(): void {}
  setRelayHardware(): void {}
  setRelayCompensation(): void {}
  loadModel(): Promise<RigModelInfo> {
    return unsupported()
  }
  unloadModel(): Promise<void> {
    return unsupported()
  }
  setSlimSize(): Promise<void> {
    return unsupported()
  }
  loadIr(): Promise<void> {
    return unsupported()
  }
  unloadIr(): Promise<void> {
    return unsupported()
  }
}

/** The engine's scenes, however a shell reaches them. */
export interface SceneTarget {
  recall(scene: number): void
  setLevel(scene: number, level: number): void
  /** Only where the engine's own document is what gets saved (native shells). */
  setLabel?(scene: number, name: string): void
  /** Write to a scene that is not playing, unheard. Null params are left alone. */
  writeBlock(
    scene: number,
    blockId: string,
    kind: BlockKind,
    params: EffectParams | null,
    bypass: boolean,
    channel?: number,
  ): void
  /** Channels A to D (issue #730). The block's in the scene that plays: */
  selectChannel(blockId: string, channel: number): void
  /** Settings for any channel, playing or not. One never used becomes a copy first. */
  writeChannel(blockId: string, kind: BlockKind, channel: number, params: EffectParams): void
  /** While its model or IR is on its way, choosing the channel keeps the old sound. */
  setChannelLoading(blockId: string, channel: number, loading: boolean): void
  /** Make a channel no scene is on unused again (issue #731). */
  clearChannel(blockId: string, channel: number): void
}

/** The scenes of the live or staged graph in the AudioWorklet. */
export class WorkletScenes implements SceneTarget {
  private readonly worklet: RigWorkletNode
  private readonly stage: boolean

  constructor(worklet: RigWorkletNode, stage: boolean) {
    this.worklet = worklet
    this.stage = stage
  }

  recall(scene: number): void {
    this.worklet.recallScene(scene, this.stage)
  }
  setLevel(scene: number, level: number): void {
    this.worklet.setSceneLevel(scene, level, this.stage)
  }
  writeBlock(
    scene: number,
    blockId: string,
    kind: BlockKind,
    params: EffectParams | null,
    bypass: boolean,
    channel?: number,
  ): void {
    const port = new CollectingPort()
    const block = new RigBlock(port, blockId, kind)
    if (params) block.setParams(params)
    block.setBypass(bypass)
    if (channel !== undefined) port.writes.push({ type: 'selectChannel', block: blockId, channel })
    this.worklet.writeScene(scene, port.writes, this.stage)
  }
  selectChannel(blockId: string, channel: number): void {
    this.worklet.selectChannel(blockId, channel, this.stage)
  }
  writeChannel(blockId: string, kind: BlockKind, channel: number, params: EffectParams): void {
    const port = new CollectingPort()
    new RigBlock(port, blockId, kind).setParams(params)
    this.worklet.writeChannel(blockId, channel, port.writes, this.stage)
  }
  setChannelLoading(blockId: string, channel: number, loading: boolean): void {
    this.worklet.setChannelLoading(blockId, channel, loading, this.stage)
  }
  clearChannel(blockId: string, channel: number): void {
    this.worklet.clearChannel(blockId, channel, this.stage)
  }
}

/**
 * Keeps the engine's eight scenes (issue #712) in step with the app's. The engine
 * holds every scene's settings, so changing scene is one message; this remembers
 * what each scene and channel was given, to send only what changed.
 */
export class SceneWriter {
  /** The scene the engine plays, and the one ordinary block writes go to. */
  live: number
  /** Whether model and cab blocks have channels in the engine (issue #730). */
  channels: boolean
  private readonly target: SceneTarget
  private written = Array.from(
    { length: PRESET_SCENE_COUNT },
    () => new Map<string, SceneBlockSettings>(),
  )
  private writtenChannels = new Map<string, (EffectParams | undefined)[]>()
  private levels: number[]
  private labels: (string | undefined)[] = []

  /** `now` is what the engine has already, when it is not eight new scenes. */
  constructor(
    target: SceneTarget,
    now?: { live?: number; levels?: readonly number[]; channels?: boolean },
  ) {
    this.target = target
    this.live = now?.live ?? 0
    this.channels = now?.channels ?? false
    this.levels = Array.from({ length: PRESET_SCENE_COUNT }, (_, i) => now?.levels?.[i] ?? 1)
  }

  /** Take over what a staged rig was given, once it is the live one. */
  adopt(staged: SceneWriter): void {
    this.live = staged.live
    this.channels = staged.channels
    this.written = staged.written
    this.writtenChannels = staged.writtenChannels
    this.levels = staged.levels
    this.labels = staged.labels
  }

  recall(scene: number): void {
    if (scene === this.live) return
    this.target.recall(scene)
    this.live = scene
  }

  setLevel(scene: number, level: number): void {
    if (this.levels[scene] === level) return
    this.levels[scene] = level
    this.target.setLevel(scene, level)
  }

  setLabel(scene: number, name: string): void {
    if (!this.target.setLabel || this.labels[scene] === name) return
    this.labels[scene] = name
    this.target.setLabel(scene, name)
  }

  /** Record settings that reached a scene through ordinary block writes. */
  note(scene: number, blockId: string, settings: SceneBlockSettings): void {
    this.written[scene]?.set(blockId, settings)
  }

  /** Write a block's settings to a scene other than the live one, unheard. */
  writeBlock(scene: number, blockId: string, kind: BlockKind, settings: SceneBlockSettings): void {
    const last = this.written[scene]?.get(blockId)
    if (this.hasChannels(kind)) {
      if (last?.channel === settings.channel && !!last?.bypass === !!settings.bypass) return
      this.target.writeBlock(scene, blockId, kind, null, settings.bypass ?? false, settings.channel)
      this.note(scene, blockId, settings)
      return
    }
    const sameParams = last?.params === settings.params
    if (sameParams && !!last.bypass === !!settings.bypass) return
    const params = sameParams ? null : ownParams(settings.params)
    this.target.writeBlock(scene, blockId, kind, params, settings.bypass ?? false)
    this.note(scene, blockId, settings)
  }

  hasChannels(kind: BlockKind): boolean {
    return this.channels && hasChannelsKind(kind)
  }

  /** The channel the block is on in the scene that plays. */
  channelOf(blockId: string): number {
    return this.written[this.live]?.get(blockId)?.channel ?? 0
  }

  selectChannel(blockId: string, channel: number): void {
    if (this.channelOf(blockId) === channel) return
    this.target.selectChannel(blockId, channel)
    this.note(this.live, blockId, {
      params: {},
      ...this.written[this.live]?.get(blockId),
      channel,
    })
  }

  /** Record a channel's settings that reached it through ordinary block writes. */
  noteChannel(blockId: string, channel: number, params: EffectParams): void {
    let known = this.writtenChannels.get(blockId)
    if (!known) this.writtenChannels.set(blockId, (known = []))
    known[channel] = params
  }

  writeChannel(blockId: string, kind: BlockKind, channel: number, params: EffectParams): void {
    const last = this.writtenChannels.get(blockId)?.[channel]
    if (last === params) return
    // A new channel is a copy, so what is not said would keep the other's value.
    const all = last ? params : { ...defaultParams(kind, params), ...params }
    this.target.writeChannel(blockId, kind, channel, all)
    this.noteChannel(blockId, channel, params)
  }

  setChannelLoading(blockId: string, channel: number, loading: boolean): void {
    this.target.setChannelLoading(blockId, channel, loading)
  }

  /** True if it was in use. Only once no scene in the engine is on it. */
  clearChannel(blockId: string, channel: number): boolean {
    const known = this.writtenChannels.get(blockId)
    if (!known?.[channel]) return false
    this.target.clearChannel(blockId, channel)
    known[channel] = undefined
    return true
  }

  forget(blockId: string): void {
    this.writtenChannels.delete(blockId)
    for (const scene of this.written) scene.delete(blockId)
  }
}

/** Turn on scenes, with channels if asked; null when the WASM is too old for scenes. */
export async function openWorkletScenes(
  worklet: RigWorkletNode,
  stage: boolean,
  channels: boolean,
): Promise<SceneWriter | null> {
  const withChannels = channels && (await worklet.enableChannels(stage))
  if (channels && !withChannels) console.warn('[rig] the engine refused channels')
  if (!(await worklet.enableScenes(stage))) return null
  return new SceneWriter(new WorkletScenes(worklet, stage), { channels: withChannels })
}
