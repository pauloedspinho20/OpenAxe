/**
 * Built-in factory set lists (e.g. "Exercises" for the factory theory scale
 * exercises), seeded once into the media library.
 */
import type { MediaItem } from './mediaDb'
import { saveSetList, type SetList } from './setlists'
import { FACTORY_THEORY_EXERCISES } from './theory/factoryExercises'

export const FACTORY_SETS_KEY = 'openaxe:factory-sets-seeded'

export interface FactorySetSpec {
  id: string
  name: string
  itemIds: readonly string[]
}

export const FACTORY_SETS: readonly FactorySetSpec[] = [
  {
    id: 'factory:set:exercises',
    name: 'Exercises',
    itemIds: FACTORY_THEORY_EXERCISES.map((e) => e.id),
  },
]

function readSeededIds(): Set<string> {
  if (typeof localStorage === 'undefined') return new Set()
  try {
    const raw = localStorage.getItem(FACTORY_SETS_KEY)
    if (!raw) return new Set()
    const parsed = JSON.parse(raw)
    if (!Array.isArray(parsed)) return new Set()
    return new Set(parsed.filter((x): x is string => typeof x === 'string'))
  } catch {
    return new Set()
  }
}

function writeSeededIds(ids: ReadonlySet<string>): void {
  if (typeof localStorage === 'undefined') return
  try {
    localStorage.setItem(FACTORY_SETS_KEY, JSON.stringify([...ids]))
  } catch {
    // Storage unavailable or full; ignore so loading the library still succeeds.
  }
}

export function clearFactorySetsSeedState(): void {
  if (typeof localStorage === 'undefined') return
  localStorage.removeItem(FACTORY_SETS_KEY)
}

let inflightSets: Promise<SetList[]> | null = null

/**
 * Seed any not-yet-seeded factory set lists ("Exercises") once their target
 * items exist in the library.
 */
export function seedFactorySets(
  existingSets: readonly SetList[],
  allItems: readonly MediaItem[],
): Promise<SetList[]> {
  if (typeof localStorage === 'undefined') return Promise.resolve([])
  if (inflightSets) return inflightSets

  const run = async (): Promise<SetList[]> => {
    const seededIds = readSeededIds()
    const pending = FACTORY_SETS.filter((spec) => !seededIds.has(spec.id))
    if (pending.length === 0) return []

    const existingSetIds = new Set(existingSets.map((s) => s.id))
    const itemIds = new Set(allItems.map((i) => i.id))
    const added: SetList[] = []
    const baseTime = Date.now()
    let changed = false

    for (let i = 0; i < pending.length; i++) {
      const spec = pending[i]!
      if (existingSetIds.has(spec.id)) {
        seededIds.add(spec.id)
        changed = true
        continue
      }
      const liveIds = spec.itemIds.filter((id) => itemIds.has(id))
      if (liveIds.length === 0) continue

      const list: SetList = {
        id: spec.id,
        name: spec.name,
        createdAt: baseTime + (pending.length - 1 - i),
        entries: liveIds.map((itemId) => ({ itemId, speed: 1, semitones: 0 })),
      }
      await saveSetList(list)
      added.push(list)
      seededIds.add(spec.id)
      changed = true
    }

    if (changed) writeSeededIds(seededIds)
    return added
  }

  inflightSets = run().finally(() => {
    inflightSets = null
  })
  return inflightSets
}
