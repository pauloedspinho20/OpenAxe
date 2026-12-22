import type { BlockKind, EffectParams } from '../engine/blocks/Block'
import type { Jack } from '../engine/gridConfig'
import type { SceneColor } from './scenes'
import type { SceneWriter } from '../engine/SceneWriter'
import type { LoopLink } from '../looper/loopStore'
import type { BlockAssets } from '../engine/BlockAssets'

/** One of a block's channels A to D (issue #730). */
export interface PresetBlockChannel {
  params: EffectParams
  modelId?: string | null
  modelName?: string | null
  irId?: string | null
  irName?: string | null
}

export interface PresetBlockData {
  id: string
  kind: BlockKind
  row: number
  col: number
  /** Meaningful for the 11 effect kinds and the 5 NAM model kinds - Cab/Tone Stack/Mixer have no bypass concept. */
  bypass?: boolean
  params: EffectParams
  /** Amp blocks only - reference into the local asset cache (see assetCache.ts). */
  modelId?: string | null
  modelName?: string | null
  /** Cab blocks only. */
  irId?: string | null
  irName?: string | null
  /** Looper: the saved loop that opens with the preset, by reference (issue #717). */
  loop?: LoopLink
  /** The channel whose params, model and IR the block shows. With `channels` only. */
  channel?: number
  /** In a preset with channels, a model or cab block's A to D; null where never used. */
  channels?: (PresetBlockChannel | null)[]
}

export interface PresetEdgeData {
  id: string
  from: Jack
  to: Jack
}

/** What one scene has a block set to (issue #712). */
export interface SceneBlockSettings {
  /** Empty for a block with channels, whose knobs live in the channel. */
  params: EffectParams
  bypass?: boolean
  channel?: number
}

export interface PresetScene {
  /** Empty for "Scene N". */
  name: string
  color: SceneColor | null
  /** Linear output gain. */
  level: number
  /** By block id. */
  blocks: Record<string, SceneBlockSettings>
}

export interface Preset {
  id: string
  name: string
  tags: string[]
  favorite: boolean
  createdAt: number
  updatedAt: number
  blocks: PresetBlockData[]
  edges: PresetEdgeData[]
  masterLevel: number
  masterMuted: boolean
  /** Eight, or absent in a preset from before scenes. `blocks` holds the active one's settings. */
  scenes?: PresetScene[]
  activeScene?: number
  /** Model and cab blocks have channels A to D (issue #730). See channels.ts. */
  hasChannels?: boolean
}

/**
 * The narrow slice of a live block capture/apply need. The "extra" methods
 * are all optional: only Amp/Cab blocks have asset methods, only the 11
 * effect kinds and the 5 NAM model kinds have bypass - callers duck-type
 * check before use, the same pattern EffectParamsPanel/BlockCard already
 * use elsewhere in the app.
 */
export interface PresetBlock {
  readonly kind: BlockKind
  getParams(): EffectParams
  setParams(params: EffectParams): void
  isBypassed?(): boolean
  setBypass?(bypassed: boolean): void
  /** The models or IRs of all its channels, missing ones included. */
  readonly assets?: BlockAssets
  getLoadedModel?(): { id: string; name: string } | null
  /** Loads go to the current channel unless they name one. */
  loadModel?(
    json: string,
    slimSize: number | undefined,
    info: { id: string; name: string },
    channel?: number,
  ): Promise<unknown>
  unloadModel?(channel?: number): Promise<void>
  getLoadedIr?(): { id: string; name: string } | null
  /** Resolves false if the engine refuses it. Without `mix`, that knob stays as it is. */
  loadIR?(
    buffer: AudioBuffer,
    mix: number | undefined,
    info: { id: string; name: string },
    channel?: number,
  ): Promise<boolean> | void
  clearIR?(channel?: number): void
  /**
   * Cache transfer for gapless adoption (issue #367): after a staged commit
   * the live facade is rebuilt around the new engine, and these carry the
   * already-live values over without re-sending them to the worklet.
   */
  snapshotBlockState?(): BlockSnapshot
  restoreBlockState?(snapshot: BlockSnapshot): void
}

export interface BlockSnapshot {
  params: EffectParams
  bypassed: boolean
  assets: BlockAssets
}

/**
 * The narrow slice of GraphRig that capture/apply need. Declared separately
 * (rather than importing GraphRig directly) so tests can pass a plain mock
 * instead of standing up a real AudioContext - same reasoning as
 * bindGraphRig's GraphRigControls.
 */
export interface PresetRig {
  listBlockIds(): string[]
  getBlock(id: string): PresetBlock | null
  addBlock(kind: BlockKind, row: number, col: number, id?: string): Promise<string>
  removeBlock(id: string): Promise<void>
  listEdgeIds(): string[]
  connect(from: Jack, to: Jack, id?: string): { ok: boolean; reason?: string }
  /** The engine's scenes, or null when it has none and a scene is sent as ordinary edits. */
  readonly scenes?: SceneWriter | null
}

/**
 * Staged-build surface for gapless preset switching (issue #367): a rig
 * under construction on the worklet's staged graph, crossfaded live by
 * commit. GraphRig's StagedRig implements this; mock rigs in tests don't
 * have to (applyPreset falls back to the teardown-and-rebuild path).
 */
export interface StagedBlockSnapshot {
  block: PresetBlock
  kind: BlockKind
  row: number
  col: number
}

export interface StagedEdgeSnapshot {
  from: Jack
  to: Jack
}

export interface StagedPresetRig {
  getBlock(id: string): PresetBlock | null
  /** Give the staged rig eight scenes, and channels; null when the engine cannot. Before any block. */
  enableScenes?(channels?: boolean): Promise<SceneWriter | null>
  readonly scenes?: SceneWriter | null
  addBlock(kind: BlockKind, row: number, col: number, id: string): Promise<string>
  /** Connect awaited against the core (unlike PresetRig's fire-and-forget). */
  connectAndWait(from: Jack, to: Jack, id: string): Promise<{ ok: boolean; reason?: string }>
  /** Crossfade the staged rig live (retries while a previous switch drains). */
  commit(): Promise<void>
  /** Abandon the staged build. */
  discard(): Promise<void>
  /**
   * Hand the staged bookkeeping over after a successful commit. Only valid
   * once commit() resolved - the live core graph IS the staged engine now.
   */
  takeEntries(): {
    blocks: Map<string, StagedBlockSnapshot>
    edges: Map<string, StagedEdgeSnapshot>
  }
}

/** A PresetRig that can build the next preset on a staged graph. */
export interface StageCapableRig extends PresetRig {
  beginStage(): Promise<StagedPresetRig>
  adoptStage(staged: StagedPresetRig): void
}
