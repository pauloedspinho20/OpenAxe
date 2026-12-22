import { ownParams, PRESET_SCENE_COUNT } from '../presets/scenes'
import type { SceneBlockSettings } from '../presets/types'
import type { BlockKind } from './blocks/Block'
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

/**
 * Keeps the engine's eight scenes (issue #712) in step with the app's. The engine
 * holds every scene's settings, so changing scene is one message; this remembers
 * what each scene was given, to send only what changed.
 */
export class SceneWriter {
  /** The scene the engine plays, and the one ordinary block writes go to. */
  live = 0
  private readonly worklet: RigWorkletNode
  private readonly stage: boolean
  private written = Array.from(
    { length: PRESET_SCENE_COUNT },
    () => new Map<string, SceneBlockSettings>(),
  )
  private levels: number[] = Array.from({ length: PRESET_SCENE_COUNT }, () => 1)

  constructor(worklet: RigWorkletNode, stage: boolean) {
    this.worklet = worklet
    this.stage = stage
  }

  /** Take over what a staged rig was given, once it is the live one. */
  adopt(staged: SceneWriter): void {
    this.live = staged.live
    this.written = staged.written
    this.levels = staged.levels
  }

  recall(scene: number): void {
    if (scene === this.live) return
    this.worklet.recallScene(scene, this.stage)
    this.live = scene
  }

  setLevel(scene: number, level: number): void {
    if (this.levels[scene] === level) return
    this.levels[scene] = level
    this.worklet.setSceneLevel(scene, level, this.stage)
  }

  /** Record settings that reached a scene through ordinary block writes. */
  note(scene: number, blockId: string, settings: SceneBlockSettings): void {
    this.written[scene]?.set(blockId, settings)
  }

  /** Write a block's settings to a scene other than the live one, unheard. */
  writeBlock(scene: number, blockId: string, kind: BlockKind, settings: SceneBlockSettings): void {
    const last = this.written[scene]?.get(blockId)
    if (last?.params === settings.params && !!last.bypass === !!settings.bypass) return
    const port = new CollectingPort()
    const block = new RigBlock(port, blockId, kind)
    if (last?.params !== settings.params) block.setParams(ownParams(settings.params))
    block.setBypass(settings.bypass ?? false)
    this.worklet.writeScene(scene, port.writes, this.stage)
    this.note(scene, blockId, settings)
  }

  forget(blockId: string): void {
    for (const scene of this.written) scene.delete(blockId)
  }
}
