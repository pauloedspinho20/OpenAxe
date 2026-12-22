/**
 * "Does the live rig have edits that are not in its saved preset?" - one
 * answer shared by everything that can throw those edits away: the preset
 * bar's slot switches, Preset Manager → Load, and closing the browser tab.
 */
import type { GraphRig } from '../engine/GraphRig'
import { useGraphStore } from '../state/graphStore'
import { useCurrentPresetStore } from '../state/currentPresetStore'
import { useSettingsStore } from '../state/settingsStore'
import { capturePreset } from './capture'
import type { Preset, PresetBlockData, PresetScene } from './types'
import { defaultParams, expandPreset, ownParams } from './scenes'

/**
 * Numbers read back from Web Audio params are 32-bit floats, so a saved 0.7
 * comes back as 0.699999988. Anything this close is the same setting.
 */
function sameValue(a: unknown, b: unknown): boolean {
  if (typeof a === 'number' && typeof b === 'number') {
    return Math.abs(a - b) <= 1e-6 * Math.max(1, Math.abs(a), Math.abs(b))
  }
  return a === b
}

/**
 * A block's params with every schema field present: a preset may store only
 * some of them (the factory scenes store a Mixer as `{}`), while the live
 * rig reports all of them. A missing field means its default.
 */
function paramsWithDefaults(
  block: Pick<PresetBlockData, 'kind' | 'params'>,
): Record<string, unknown> {
  return { ...defaultParams(block.kind, block.params), ...block.params }
}

function sameBlock(a: PresetBlockData, b: PresetBlockData): boolean {
  if (
    a.id !== b.id ||
    a.kind !== b.kind ||
    a.row !== b.row ||
    a.col !== b.col ||
    (a.bypass ?? false) !== (b.bypass ?? false) ||
    (a.modelId ?? null) !== (b.modelId ?? null) ||
    (a.irId ?? null) !== (b.irId ?? null) ||
    a.loop?.id !== b.loop?.id
  ) {
    return false
  }
  return sameParams(a, b) && sameChannels(a, b)
}

function sameChannels(a: PresetBlockData, b: PresetBlockData): boolean {
  if (!a.channels || !b.channels) return a.channels === b.channels
  return b.channels.every((y, i) => {
    const x = a.channels![i] ?? null
    if (!x || !y) return x === y
    return (
      (x.modelId ?? null) === (y.modelId ?? null) &&
      (x.irId ?? null) === (y.irId ?? null) &&
      sameParams({ kind: a.kind, params: x.params }, { kind: a.kind, params: y.params })
    )
  })
}

function sameParams(
  a: Pick<PresetBlockData, 'kind' | 'params'>,
  b: Pick<PresetBlockData, 'kind' | 'params'>,
): boolean {
  if (a.params === b.params) return true
  const pa = paramsWithDefaults(a)
  const pb = paramsWithDefaults(b)
  const keys = new Set([...Object.keys(pa), ...Object.keys(pb)])
  for (const key of keys) if (!sameValue(pa[key], pb[key])) return false
  return true
}

/**
 * Content-only comparison - ignores id/name/tags/favorite/timestamps, which
 * aren't "unsaved changes", and model/IR display names (the ids decide).
 *
 * The master MUTE is ignored too. It is the output rail's safety switch, not
 * part of the tone: "Start muted" and Settings → General → "Power on muted"
 * press it on every start, and counting that as an edit lit SAVE and made
 * every preset switch ask about changes nobody made. A save still records it.
 */
export function presetContentEquals(a: Preset, b: Preset): boolean {
  if (b.scenes) {
    const [x, y] = [expandPreset(a), expandPreset(b)]
    // The scene that is showing is not an edit, so the blocks are compared for
    // what the scenes share and each scene for its own settings.
    return (
      sameRig({ ...x, blocks: x.blocks.map(shared) }, { ...y, blocks: y.blocks.map(shared) }) &&
      x.scenes.every((scene, i) => sameScene(scene, y.scenes[i]!, y.blocks))
    )
  }
  return sameRig(a, b)
}

function shared(block: PresetBlockData): PresetBlockData {
  // Which channel shows is the scene's; the channels themselves are compared whole.
  if (block.channels) return { ...block, bypass: false, params: {}, modelId: null, irId: null }
  const own = ownParams(block.params)
  const params = Object.fromEntries(Object.entries(block.params).filter(([key]) => !(key in own)))
  return { ...block, bypass: false, params }
}

function sameScene(a: PresetScene, b: PresetScene, blocks: PresetBlockData[]): boolean {
  return (
    a.name === b.name &&
    a.color === b.color &&
    sameValue(a.level, b.level) &&
    blocks.every(({ id, kind }) => {
      const [x, y] = [a.blocks[id], b.blocks[id]]
      if (!x || !y) return x === y
      return (
        !!x.bypass === !!y.bypass &&
        x.channel === y.channel &&
        (x.params === y.params ||
          sameParams({ kind, params: ownParams(x.params) }, { kind, params: ownParams(y.params) }))
      )
    })
  )
}

function sameRig(a: Preset, b: Preset): boolean {
  return (
    a.blocks.length === b.blocks.length &&
    a.blocks.every((block, i) => sameBlock(block, b.blocks[i]!)) &&
    JSON.stringify(a.edges) === JSON.stringify(b.edges) &&
    sameValue(a.masterLevel, b.masterLevel)
  )
}

/**
 * True when the live rig differs from the preset it was loaded from - or,
 * for a slot with no saved preset, when anything is on the grid at all.
 * Always false while powered off (nothing to capture) and mid-switch (the
 * graph still holds the previous preset, which is not a user edit).
 */
export function hasUnsavedChanges(
  rig: GraphRig | null,
  saved: Preset | null,
  switching: boolean,
  blockCount: number,
): boolean {
  if (!rig || switching) return false
  if (!saved) return blockCount > 0
  const current = capturePreset(saved.id, saved.name, rig, useGraphStore, {})
  return !presetContentEquals(saved, current)
}

/** {@link hasUnsavedChanges}, read from the stores as they are right now. */
export function currentRigHasUnsavedChanges(rig: GraphRig | null): boolean {
  return hasUnsavedChanges(
    rig,
    useCurrentPresetStore.getState().saved,
    useCurrentPresetStore.getState().switching,
    useGraphStore.getState().blocks.length,
  )
}

/**
 * Whether replacing the rig right now should ask first: there are unsaved
 * changes and the user has not turned the warning off (Settings → General).
 */
export function shouldWarnBeforeDiscarding(rig: GraphRig | null): boolean {
  return useSettingsStore.getState().warnUnsavedPreset && currentRigHasUnsavedChanges(rig)
}
