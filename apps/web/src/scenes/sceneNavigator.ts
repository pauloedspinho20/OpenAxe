/**
 * Engine-agnostic scene/slot navigation - a module-level singleton, not a
 * hook, since the MIDI dispatcher (see midi/dispatch.ts) listens to raw
 * `MIDIInput.onmidimessage` outside React and must call the exact same
 * logic the keyboard hook and SceneBar buttons use. React's only job is
 * registering the live `rig`/`context` when the engine powers on/off (see
 * hooks/useSceneEngine.ts); everything else calls the plain functions below.
 *
 * Behavioral contract (depended on by the MIDI dispatcher and useSceneHotkeys):
 * - Every entry point funnels through one private `applySlot` - no
 *   duplicated logic anywhere.
 * - The pointer (`sceneStore.activeScene`/`activeSlot`) moves as soon as a
 *   request wins the race below, even if there's no engine registered or
 *   the slot is empty - so the UI highlights instantly and a choice made
 *   while powered off is honored the moment the engine comes up.
 * - Serialized, latest-wins: every call is stamped with a monotonic
 *   sequence number at call time; by the time a queued call's turn to run
 *   arrives, it checks whether it's still the most recent request and
 *   no-ops (`reason: 'superseded'`) if not, before ever touching the
 *   pointer or the engine. This is what makes stomping a footswitch four
 *   times fast apply only the last preset instead of racing
 *   `applyPreset`'s rig-teardown-and-rebuild against itself.
 * - `goToScene` loads that scene's current `activeSlot` if it's non-empty,
 *   else the first non-empty slot, else nothing - matches hardware
 *   bank-switching (stay on the same footswitch position when it's usable).
 * - `nextScene`/`prevScene` wrap 63<->0; `nextSlot`/`prevSlot` wrap within
 *   the current scene.
 * - Never throws - `applyPreset` errors are caught, returned as
 *   `reason: 'error'`, and surfaced via toast.
 * - Also resolves and stores the "current preset" baseline in
 *   currentPresetStore (see state/currentPresetStore.ts) - what SceneBar's
 *   always-visible Save button diffs the live rig against. Resolved
 *   whenever a slot's preset id is known, independent of whether an engine
 *   is registered, so it's already correct the moment one comes up.
 * - Landing on an empty slot clears the grid (live rig, when one's
 *   registered, and the store either way) rather than leaving whatever the
 *   previous slot loaded still sitting there.
 */
import { presetScenesEnabled } from '../config/presetScenes'
import { applyPreset, type MissingAsset } from '../presets/apply'
import { getPreset } from '../presets/presetStore'
import type { Preset, PresetRig } from '../presets/types'
import { preloadPresets } from '../engine/modelPreloader'
import { useCurrentPresetStore } from '../state/currentPresetStore'
import { useGraphStore } from '../state/graphStore'
import { useSelection } from '../state/selection'
import { toast } from '@openaxe/ui'
import { usePresetBankStore } from '../state/presetBankStore'
import { useSceneStore } from '../state/sceneStore'
import { useEngineVersion } from '../state/engineVersion'
import { SCENE_COUNT, SLOTS_PER_SCENE } from './types'

export type SceneNavSource = 'ui' | 'keyboard' | 'midi' | 'boot'

export type SceneNavFailure =
  | 'no-engine'
  | 'not-hydrated'
  | 'out-of-range'
  | 'empty-slot'
  | 'missing-preset'
  | 'superseded'
  | 'error'

export interface SceneNavResult {
  ok: boolean
  reason?: SceneNavFailure
  scene: number
  slot: number
  presetId: string | null
  missingAssets?: MissingAsset[]
}

/** Same, for the 512 preset slots (issue #712). */
export interface PresetNavResult extends Omit<SceneNavResult, 'scene' | 'slot'> {
  bankSlot: number
}

export interface SceneNavOptions {
  source?: SceneNavSource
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

/**
 * Empties the grid - every live block on the rig (if one's registered) and
 * the store's block/edge list either way, keeping master level/mute as-is.
 * Mirrors applyPreset's own teardown loop, just with nothing to rebuild.
 */
async function clearGrid(): Promise<void> {
  if (target) {
    for (const id of [...target.rig.listBlockIds()]) {
      await target.rig.removeBlock(id)
    }
    useEngineVersion.getState().bump()
  }
  const { masterLevel, masterMuted } = useGraphStore.getState()
  useGraphStore.getState().loadGraph([], [], masterLevel, masterMuted)
  useSelection.getState().clear()
}

/**
 * Best-effort prefetch of the current scene's sibling slots after a switch
 * (issue #367): their models become resident in the preloader so the NEXT
 * switch finds them without an IndexedDB read or decode. Never throws and
 * never blocks the switch that triggered it.
 */
async function prefetchSceneSiblings(scene: number, excludeSlot: number): Promise<void> {
  try {
    const sceneData = useSceneStore.getState().scenes[scene]
    if (!sceneData) return
    const bank = usePresetBankStore.getState()
    const presets: Array<Preset | null> = []
    for (let s = 0; s < sceneData.slots.length; s++) {
      if (s === excludeSlot) continue
      const bankSlot = sceneData.slots[s]
      const presetId = bankSlot != null ? (bank.slots[bankSlot] ?? null) : null
      presets.push(presetId ? await getPreset(presetId) : null)
    }
    await preloadPresets(presets)
  } catch {
    // A miss just parses on demand at switch time.
  }
}

async function applySlot(scene: number, slot: number, mySeq: number): Promise<SceneNavResult> {
  if (mySeq !== seq) return { ok: false, reason: 'superseded', scene, slot, presetId: null }

  const store = useSceneStore.getState()
  if (!store.hydrated) return { ok: false, reason: 'not-hydrated', scene, slot, presetId: null }
  if (scene < 0 || scene >= SCENE_COUNT || slot < 0 || slot >= SLOTS_PER_SCENE) {
    return { ok: false, reason: 'out-of-range', scene, slot, presetId: null }
  }

  useSceneStore.getState().setActive(scene, slot)
  const bankSlot = useSceneStore.getState().scenes[scene]?.slots[slot] ?? null
  // Resolve the scene slot's preset-bank reference to an actual preset id.
  const presetId = bankSlot != null ? (usePresetBankStore.getState().slots[bankSlot] ?? null) : null

  // Once presets hold scenes, the slot in the 512 list is what is current.
  if (presetScenesEnabled() && bankSlot != null) usePresetBankStore.getState().setActive(bankSlot)
  const result = await loadPreset(presetId, mySeq)
  // Prefetch siblings for the next switch - deliberately not awaited.
  if (result.ok) void prefetchSceneSiblings(scene, slot)
  return { ...result, scene, slot }
}

/** Load a preset, or clear the grid when there is none, unless a newer request came in. */
async function loadPreset(
  presetId: string | null,
  mySeq: number,
): Promise<Omit<SceneNavResult, 'scene' | 'slot'>> {
  if (!presetId) {
    useCurrentPresetStore.getState().setSaved(null)
    // Mark the switch in flight so the Save button doesn't read the
    // not-yet-cleared grid as unsaved work against the empty baseline.
    useSceneStore.getState().setSwitching(true)
    try {
      await clearGrid()
    } finally {
      if (mySeq === seq) useSceneStore.getState().setSwitching(false)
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

  useSceneStore.getState().setSwitching(true)
  try {
    const result = await applyPreset(target.context, preset, target.rig, useGraphStore)
    if (mySeq !== seq) return { ok: false, reason: 'superseded', presetId }
    useEngineVersion.getState().bump()
    if (result.missingAssets.length > 0) {
      toast.warning(
        `${result.missingAssets.length} model/IR reference(s) aren't cached on this device: ` +
          result.missingAssets.map((a) => a.name).join(', '),
        { description: 'The scene loaded, but those assets are missing locally.' },
      )
    }
    return { ok: true, presetId, missingAssets: result.missingAssets }
  } catch (err) {
    toast.error(err instanceof Error ? err.message : String(err))
    return { ok: false, reason: 'error', presetId }
  } finally {
    useSceneStore.getState().setSwitching(false)
  }
}

/** The preset that is or was loaded: before one is chosen, what the old scene slot points at. */
function activePreset(): number {
  const { active, slots } = usePresetBankStore.getState()
  if (active !== null) return active
  const { scenes, activeScene, activeSlot } = useSceneStore.getState()
  return (
    scenes[activeScene]?.slots[activeSlot] ??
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

async function applyBankSlot(bankSlot: number, mySeq: number): Promise<PresetNavResult> {
  const bank = usePresetBankStore.getState()
  const failed = { ok: false, bankSlot, presetId: null }
  if (mySeq !== seq) return { ...failed, reason: 'superseded' }
  if (!bank.hydrated) return { ...failed, reason: 'not-hydrated' }
  if (!(bankSlot in bank.slots)) return { ...failed, reason: 'out-of-range' }
  bank.setActive(bankSlot)
  const result = await loadPreset(bank.slots[bankSlot] ?? null, mySeq)
  if (result.ok) {
    const near = [neighbour(bankSlot, 1), neighbour(bankSlot, -1)].map((i) => bank.slots[i])
    // Best effort, and not awaited: a miss is only read when it is chosen.
    void Promise.all(near.map((id) => (id ? getPreset(id) : null)))
      .then(preloadPresets)
      .catch(() => {})
  }
  return { ...result, bankSlot }
}

function requestPreset(bankSlot: number): Promise<PresetNavResult> {
  const mySeq = ++seq
  // The bar follows at once, so quick presses of "next" count from the latest one.
  if (bankSlot in usePresetBankStore.getState().slots) {
    usePresetBankStore.getState().setActive(bankSlot)
  }
  return enqueue(() => applyBankSlot(bankSlot, mySeq))
}

function requestSlot(scene: number, slot: number): Promise<SceneNavResult> {
  const mySeq = ++seq
  return enqueue(() => applySlot(scene, slot, mySeq))
}

/** Resolves which slot `goToScene`/`nextScene`/`prevScene` should actually land on for a target scene. */
function resolveSceneEntrySlot(scene: number): number {
  const state = useSceneStore.getState()
  const sceneData = state.scenes[scene]
  if (!sceneData) return 0
  if (sceneData.slots[state.activeSlot] != null) return state.activeSlot
  const firstFilled = sceneData.slots.findIndex((s) => s != null)
  return firstFilled === -1 ? 0 : firstFilled
}

export const SceneNavigator = {
  setTarget(next: SceneNavigatorTarget | null): void {
    target = next
  },

  isReady(): boolean {
    return target !== null
  },

  getActive(): { scene: number; slot: number; presetId: string | null } {
    const state = useSceneStore.getState()
    const bankSlot = state.scenes[state.activeScene]?.slots[state.activeSlot] ?? null
    const presetId =
      bankSlot != null ? (usePresetBankStore.getState().slots[bankSlot] ?? null) : null
    return { scene: state.activeScene, slot: state.activeSlot, presetId }
  },

  goToSlot(slot: number, _opts?: SceneNavOptions): Promise<SceneNavResult> {
    const scene = useSceneStore.getState().activeScene
    return requestSlot(scene, slot)
  },

  goToScene(scene: number, _opts?: SceneNavOptions): Promise<SceneNavResult> {
    return requestSlot(scene, resolveSceneEntrySlot(scene))
  },

  nextScene(opts?: SceneNavOptions): Promise<SceneNavResult> {
    const scene = wrap(useSceneStore.getState().activeScene + 1, SCENE_COUNT)
    return SceneNavigator.goToScene(scene, opts)
  },

  prevScene(opts?: SceneNavOptions): Promise<SceneNavResult> {
    const scene = wrap(useSceneStore.getState().activeScene - 1, SCENE_COUNT)
    return SceneNavigator.goToScene(scene, opts)
  },

  nextSlot(_opts?: SceneNavOptions): Promise<SceneNavResult> {
    const state = useSceneStore.getState()
    return requestSlot(state.activeScene, wrap(state.activeSlot + 1, SLOTS_PER_SCENE))
  },

  prevSlot(_opts?: SceneNavOptions): Promise<SceneNavResult> {
    const state = useSceneStore.getState()
    return requestSlot(state.activeScene, wrap(state.activeSlot - 1, SLOTS_PER_SCENE))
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

  /** Load the current preset again as it was last saved. */
  reloadActive(_opts?: SceneNavOptions): Promise<SceneNavResult | PresetNavResult> {
    if (presetScenesEnabled()) return requestPreset(activePreset())
    const state = useSceneStore.getState()
    return requestSlot(state.activeScene, state.activeSlot)
  },
}
