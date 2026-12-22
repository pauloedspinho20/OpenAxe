/**
 * Reads the 64 scenes of 8 preset slots from before presets held scenes, for the
 * move to the new format and for old backups (see presets/move/). Nothing writes them.
 */
import { PRESET_SLOT_COUNT } from '../presets/presetBank'
import { STORE_SCENES } from '../storage/db'
import { kvGet } from '../storage/kv'
import { SCENE_COUNT, SLOTS_PER_SCENE, type Scene, type SceneBank } from './types'

/** Normalizes whatever's stored - null if there is nothing. */
export async function loadSceneBank(): Promise<SceneBank | null> {
  const result = await kvGet<SceneBank>(STORE_SCENES, 'default')
  return result ? normalizeBank(result) : null
}

function normalizeScene(raw: unknown, index: number): Scene {
  const r = (raw ?? {}) as Partial<Scene>
  const slots = Array.isArray(r.slots) ? r.slots : []
  return {
    index,
    name: typeof r.name === 'string' ? r.name : '',
    slots: Array.from({ length: SLOTS_PER_SCENE }, (_, i) => {
      const v = slots[i]
      return typeof v === 'number' && Number.isInteger(v) && v >= 0 && v < PRESET_SLOT_COUNT
        ? v
        : null
    }),
  }
}

/**
 * Defensively pads/truncates array lengths and clamps indices - this is the
 * one persisted structure the whole UI indexes into blindly (scene[i],
 * slots[j]), so a corrupt or older-shape record must not crash the app on
 * boot. Returns null only if `raw` isn't even object-shaped.
 */
export function normalizeBank(raw: unknown): SceneBank | null {
  if (typeof raw !== 'object' || raw === null) return null
  const r = raw as Partial<SceneBank>
  const rawScenes = Array.isArray(r.scenes) ? r.scenes : []
  const scenes = Array.from({ length: SCENE_COUNT }, (_, i) => normalizeScene(rawScenes[i], i))
  const clamp = (n: unknown, max: number) => (typeof n === 'number' && n >= 0 && n < max ? n : 0)
  return {
    id: 'default',
    version: 1,
    scenes,
    activeScene: clamp(r.activeScene, SCENE_COUNT),
    activeSlot: clamp(r.activeSlot, SLOTS_PER_SCENE),
    updatedAt: typeof r.updatedAt === 'number' ? r.updatedAt : 0,
  }
}
