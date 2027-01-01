/**
 * Moves between the 512 presets and the eight scenes of the current one - a
 * module-level singleton, not a hook, since the MIDI dispatcher (see
 * midi/dispatch.ts) listens to raw `MIDIInput.onmidimessage` outside React and
 * must call the exact same logic the keyboard hook and the bars use. React's
 * only job is registering the live `rig`/`context` when the engine powers on/off
 * (see hooks/useSceneEngine.ts); everything else calls the plain functions below.
 *
 * Behavioral contract:
 * - The pointer (`presetBankStore.active`) moves at once, even if there's no engine
 *   registered or the slot is empty - so the UI highlights instantly and a choice
 *   made while powered off is honored the moment the engine comes up.
 * - Serialized, latest-wins: every preset change is stamped with a monotonic
 *   sequence number; by the time a queued one's turn comes, it no-ops
 *   (`reason: 'superseded'`) if a newer one was made. Stomping a footswitch four
 *   times fast applies only the last preset instead of racing `applyPreset`'s
 *   rig-teardown-and-rebuild against itself.
 * - Next and previous skip empty slots and go round the ends.
 * - A block placed after a load was asked for is kept: it belongs to the preset
 *   being loaded, like a scene chosen then.
 * - Changing scene is immediate: the engine already holds all eight.
 * - Never throws - `applyPreset` errors are caught, returned as
 *   `reason: 'error'`, and surfaced via toast.
 * - Also keeps the "current preset" baseline in currentPresetStore, which the Save
 *   button diffs the live rig against. It is set whether or not an engine is
 *   registered, so it's already correct the moment one comes up.
 * - Landing on an empty slot clears the grid (live rig, when one's registered, and
 *   the store either way) rather than leaving the previous preset there.
 */
import { applyPreset, type MissingAsset } from '../presets/apply'
import { getPreset } from '../presets/presetStore'
import type { Preset, PresetRig } from '../presets/types'
import { trackRigLoad } from '../state/rigLoadStore'
import { preloadPresets } from '../engine/modelPreloader'
import { useCurrentPresetStore } from '../state/currentPresetStore'
import { useGraphStore } from '../state/graphStore'
import { placementMark, replaceKeepingPlaced } from '../state/placedBlocks'
import { useSelection } from '../state/selection'
import { toast } from '@openaxe/ui'
import { usePresetBankStore } from '../state/presetBankStore'
import { useEngineVersion } from '../state/engineVersion'

export type PresetNavFailure =
  | 'no-engine'
  | 'not-hydrated'
  | 'out-of-range'
  | 'empty-slot'
  | 'missing-preset'
  | 'superseded'
  | 'error'

export interface PresetNavResult {
  ok: boolean
  reason?: PresetNavFailure
  bankSlot: number
  presetId: string | null
  missingAssets?: MissingAsset[]
}

export interface SceneNavigatorTarget {
  rig: PresetRig
  context: AudioContext
}

let target: SceneNavigatorTarget | null = null
let seq = 0
/** Serializes every apply so two overlapping calls can never interleave `applyPreset` on the same rig. */
let chain: Promise<unknown> = Promise.resolve()
let queued = 0

function enqueue<T>(fn: () => Promise<T>): Promise<T> {
  queued++
  const result = chain.then(fn, fn).finally(() => queued--)
  chain = result.then(
    () => undefined,
    () => undefined,
  )
  return result
}

function wrap(n: number, count: number): number {
  return ((n % count) + count) % count
}

const EMPTY_PRESET: Preset = {
  id: '',
  name: '',
  tags: [],
  favorite: false,
  createdAt: 0,
  updatedAt: 0,
  blocks: [],
  edges: [],
  masterLevel: 1,
  masterMuted: false,
  hasChannels: true,
}

/**
 * Empties the grid - every live block on the rig (if one's registered) and
 * the store's block/edge list either way, keeping master level/mute as-is.
 * Mirrors applyPreset's own teardown loop, just with nothing to rebuild.
 */
async function clearGrid(mark: number): Promise<void> {
  const { masterLevel, masterMuted } = useGraphStore.getState()
  if (target?.rig.scenes?.channels === false) {
    // The last preset was from before channels. What is built here gets them, and an
    // engine can only turn them on for a new rig.
    const empty = { ...EMPTY_PRESET, masterLevel, masterMuted }
    await applyPreset(target.context, empty, target.rig, useGraphStore, mark)
    useEngineVersion.getState().bump()
    return
  }
  if (target) {
    for (const id of [...target.rig.listBlockIds()]) {
      await target.rig.removeBlock(id)
    }
    useEngineVersion.getState().bump()
  }
  const kept = replaceKeepingPlaced(useGraphStore, mark, () =>
    useGraphStore.getState().loadGraph([], [], masterLevel, masterMuted, {
      hasChannels: true,
    }),
  )
  if (!kept.has(useSelection.getState().selectedBlockId ?? '')) useSelection.getState().clear()
}

/** Load a preset, or clear the grid when there is none, unless a newer request came in. */
async function loadPreset(
  presetId: string | null,
  mySeq: number,
  mark: number,
): Promise<Omit<PresetNavResult, 'bankSlot'>> {
  if (!presetId) {
    useCurrentPresetStore.getState().setSaved(null)
    // Mark the switch in flight so the Save button doesn't read the
    // not-yet-cleared grid as unsaved work against the empty baseline.
    useCurrentPresetStore.getState().setSwitching(true)
    try {
      await clearGrid(mark)
    } finally {
      if (mySeq === seq) useCurrentPresetStore.getState().setSwitching(false)
    }
    if (mySeq !== seq) return { ok: false, reason: 'superseded', presetId: null }
    return { ok: false, reason: 'empty-slot', presetId: null }
  }

  const preset = await getPreset(presetId)
  if (mySeq !== seq) return { ok: false, reason: 'superseded', presetId }
  if (!preset) {
    useCurrentPresetStore.getState().setSaved(null)
    return { ok: false, reason: 'missing-preset', presetId }
  }

  // The "current preset" baseline the Save button diffs against - resolved
  // regardless of engine power state, so it's already correct the moment
  // the engine comes up.
  useCurrentPresetStore.getState().setSaved(preset)

  if (!target) return { ok: false, reason: 'no-engine', presetId }

  useCurrentPresetStore.getState().setSwitching(true)
  try {
    const result = await applyPreset(target.context, preset, target.rig, useGraphStore, mark)
    if (mySeq !== seq) return { ok: false, reason: 'superseded', presetId }
    useEngineVersion.getState().bump()
    if (result.missingAssets.length > 0) {
      toast.warning(
        `${result.missingAssets.length} model/IR reference(s) aren't cached on this device: ` +
          result.missingAssets.map((a) => a.name).join(', '),
        { description: 'The preset loaded, but those assets are missing locally.' },
      )
    }
    return { ok: true, presetId, missingAssets: result.missingAssets }
  } catch (err) {
    toast.error(err instanceof Error ? err.message : String(err))
    return { ok: false, reason: 'error', presetId }
  } finally {
    useCurrentPresetStore.getState().setSwitching(false)
  }
}

/** The preset that is or was loaded: before one is chosen, the first in the list. */
function activePreset(): number {
  const { active, slots } = usePresetBankStore.getState()
  return (
    active ??
    Math.max(
      0,
      slots.findIndex((id) => id !== null),
    )
  )
}

/** The nearest filled slot in a direction, going round the ends. */
function neighbour(from: number, step: 1 | -1): number {
  const { slots } = usePresetBankStore.getState()
  for (let i = 1; i < slots.length; i++) {
    const at = wrap(from + i * step, slots.length)
    if (slots[at] != null) return at
  }
  return from
}

async function applyBankSlot(
  bankSlot: number,
  mySeq: number,
  mark: number,
): Promise<PresetNavResult> {
  const bank = usePresetBankStore.getState()
  const failed = { ok: false, bankSlot, presetId: null }
  if (mySeq !== seq) return { ...failed, reason: 'superseded' }
  if (!bank.hydrated) return { ...failed, reason: 'not-hydrated' }
  if (!(bankSlot in bank.slots)) return { ...failed, reason: 'out-of-range' }
  bank.setActive(bankSlot)
  const result = await loadPreset(bank.slots[bankSlot] ?? null, mySeq, mark)
  if (result.ok) {
    const near = [neighbour(bankSlot, 1), neighbour(bankSlot, -1)].map((i) => bank.slots[i])
    // Best effort, and not awaited: a miss is only read when it is chosen.
    void Promise.all(near.map((id) => (id ? getPreset(id) : null)))
      .then(preloadPresets)
      .catch(() => {})
  }
  return { ...result, bankSlot }
}

function requestPreset(bankSlot: number, mark = placementMark()): Promise<PresetNavResult> {
  const mySeq = ++seq
  // The bar follows at once, so quick presses of "next" count from the latest one.
  if (bankSlot in usePresetBankStore.getState().slots) {
    usePresetBankStore.getState().setActive(bankSlot)
  }
  return trackRigLoad(enqueue(() => applyBankSlot(bankSlot, mySeq, mark)))
}

export const SceneNavigator = {
  setTarget(next: SceneNavigatorTarget | null): void {
    target = next
  },

  isReady(): boolean {
    return target !== null
  },

  getActivePreset(): number {
    return activePreset()
  },

  goToPreset(bankSlot: number): Promise<PresetNavResult> {
    return requestPreset(bankSlot)
  },

  nextPreset(): Promise<PresetNavResult> {
    return requestPreset(neighbour(activePreset(), 1))
  },

  prevPreset(): Promise<PresetNavResult> {
    return requestPreset(neighbour(activePreset(), -1))
  },

  /**
   * Choose one of the current preset's eight scenes. One chosen while a preset is
   * loading belongs to that preset: footswitches often send both together.
   */
  selectPresetScene(scene: number): Promise<void> {
    const select = () => useGraphStore.getState().selectScene(scene)
    if (queued > 0) return enqueue(async () => select())
    select()
    return Promise.resolve()
  },

  stepPresetScene(step: 1 | -1): void {
    const go = () => {
      const { scenes, activeScene, selectScene } = useGraphStore.getState()
      if (scenes) selectScene(wrap(activeScene + step, scenes.length))
    }
    if (queued === 0) go()
    else void enqueue(async () => go())
  },

  /** One scene of a preset, loading the preset only when another one is current. */
  goToRig(presetId: string, scene: number): Promise<void> {
    const { slots } = usePresetBankStore.getState()
    const bankSlot = slots.indexOf(presetId)
    if (bankSlot < 0) return Promise.resolve()
    const loaded = useCurrentPresetStore.getState().saved?.id === presetId
    const ready =
      loaded && activePreset() === bankSlot ? Promise.resolve() : requestPreset(bankSlot)
    return Promise.all([ready, SceneNavigator.selectPresetScene(scene)]).then(() => undefined)
  },

  /**
   * Load the current preset again as it was last saved. `mark` is when that was
   * called for, if earlier than now (see useSceneEngine).
   */
  reloadActive(mark?: number): Promise<PresetNavResult> {
    return requestPreset(activePreset(), mark)
  },
}
