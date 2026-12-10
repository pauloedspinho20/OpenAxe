/**
 * "Does the live rig have edits that are not in its saved preset?" - one
 * answer shared by everything that can throw those edits away: the preset
 * bar's slot switches, Preset Manager → Load, and closing the browser tab.
 */
import type { GraphRig } from '../engine/GraphRig'
import { useGraphStore } from '../state/graphStore'
import { useCurrentPresetStore } from '../state/currentPresetStore'
import { useSceneStore } from '../state/sceneStore'
import { useSettingsStore } from '../state/settingsStore'
import { capturePreset } from './capture'
import type { Preset } from './types'

/** Content-only comparison - ignores id/name/tags/favorite/timestamps, which aren't "unsaved changes." */
export function presetContentEquals(a: Preset, b: Preset): boolean {
  return (
    JSON.stringify(a.blocks) === JSON.stringify(b.blocks) &&
    JSON.stringify(a.edges) === JSON.stringify(b.edges) &&
    a.masterLevel === b.masterLevel &&
    a.masterMuted === b.masterMuted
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
    useSceneStore.getState().switching,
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
