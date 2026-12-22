import { ownParams, PRESET_SCENE_COUNT } from '../presets/scenes'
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
  setLabel?(scene: number, name: string, color: string): void
  /** Write to a scene that is not playing, unheard. Null params are left alone. */
  writeBlock(
    scene: number,
    blockId: string,
    kind: BlockKind,
    params: EffectParams | null,
    bypass: boolean,
  ): void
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
  ): void {
    const port = new CollectingPort()
    const block = new RigBlock(port, blockId, kind)
    if (params) block.setParams(params)
    block.setBypass(bypass)
    this.worklet.writeScene(scene, port.writes, this.stage)
  }
}

/**
 * Keeps the engine's eight scenes (issue #712) in step with the app's. The engine
 * holds every scene's settings, so changing scene is one message; this remembers
 * what each scene was given, to send only what changed.
 */
export class SceneWriter {
  /** The scene the engine plays, and the one ordinary block writes go to. */
  live: number
  private readonly target: SceneTarget
  private written = Array.from(
    { length: PRESET_SCENE_COUNT },
    () => new Map<string, SceneBlockSettings>(),
  )
  private levels: number[]
  private labels: (string | undefined)[] = []

  /** `now` is what the engine has already, when it is not eight new scenes. */
  constructor(target: SceneTarget, now?: { live: number; levels: readonly number[] }) {
    this.target = target
    this.live = now?.live ?? 0
    this.levels = Array.from({ length: PRESET_SCENE_COUNT }, (_, i) => now?.levels[i] ?? 1)
  }

  /** Take over what a staged rig was given, once it is the live one. */
  adopt(staged: SceneWriter): void {
    this.live = staged.live
    this.written = staged.written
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

  setLabel(scene: number, name: string, color: string): void {
    const label = `${color}:${name}`
    if (!this.target.setLabel || this.labels[scene] === label) return
    this.labels[scene] = label
    this.target.setLabel(scene, name, color)
  }

  /** Record settings that reached a scene through ordinary block writes. */
  note(scene: number, blockId: string, settings: SceneBlockSettings): void {
    this.written[scene]?.set(blockId, settings)
  }

  /** Write a block's settings to a scene other than the live one, unheard. */
  writeBlock(scene: number, blockId: string, kind: BlockKind, settings: SceneBlockSettings): void {
    const last = this.written[scene]?.get(blockId)
    const sameParams = last?.params === settings.params
    if (sameParams && !!last.bypass === !!settings.bypass) return
    const params = sameParams ? null : ownParams(settings.params)
    this.target.writeBlock(scene, blockId, kind, params, settings.bypass ?? false)
    this.note(scene, blockId, settings)
  }

  forget(blockId: string): void {
    for (const scene of this.written) scene.delete(blockId)
  }
}
