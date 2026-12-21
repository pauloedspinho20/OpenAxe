/**
 * Built-in factory theory tab exercises: seeded once into the media library
 * so TABS and THEORY have ready-to-play scale exercises out of the box.
 */
import { hashFile } from '../library'
import { DEFAULT_PRACTICE, saveMedia, saveMediaFile, type MediaItem } from '../mediaDb'
import { FACTORY_TAG, THEORY_TAG } from '../mediaViews'
import { scaleExerciseTex, type Direction, type Pattern, type Rhythm } from './generate'
import { pitchSet, positionBoxes } from './neck'
import { parseRoot } from './pitch'
import { scaleById, scaleNotes } from './scales'
import { FRETS, GUITARS } from './theoryShared'

export const FACTORY_THEORY_EXERCISES_KEY = 'openaxe:factory-theory-exercises-seeded'

export interface FactoryTheoryExerciseSpec {
  id: string
  name: string
  artist: string
  fileName: string
  root: string
  scaleId: string
  key: string
  tempo: number
  rhythm: Rhythm
  direction: Direction
  pattern: Pattern
}

export const FACTORY_THEORY_EXERCISES: readonly FactoryTheoryExerciseSpec[] = [
  {
    id: 'factory:theory:a-minor-pentatonic',
    name: 'A Minor Pentatonic',
    artist: 'OpenAxe Factory',
    fileName: 'A Minor Pentatonic.atex',
    root: 'A',
    scaleId: 'minor-pentatonic',
    key: 'Am',
    tempo: 90,
    rhythm: 8,
    direction: 'updown',
    pattern: 'straight',
  },
  {
    id: 'factory:theory:c-ionian-major',
    name: 'C Ionian Major Scale',
    artist: 'OpenAxe Factory',
    fileName: 'C Ionian Major Scale.atex',
    root: 'C',
    scaleId: 'major',
    key: 'C',
    tempo: 90,
    rhythm: 8,
    direction: 'updown',
    pattern: 'straight',
  },
]

/** Build the AlphaTex score for a factory scale exercise on standard 6-string guitar. */
export function buildFactoryExerciseTex(spec: FactoryTheoryExerciseSpec): string {
  const guitar = GUITARS[0]!
  const scale = scaleById(spec.scaleId)
  const root = parseRoot(spec.root)
  if (!scale || !root) {
    throw new Error(`Invalid factory theory exercise spec: ${spec.id}`)
  }
  const notes = scaleNotes(spec.root, scale)
  const set = pitchSet(
    root.pc,
    notes.map((n) => ({ pc: n.pc, label: n.degree.label })),
  )
  const perString = scale.degrees.length <= 6 ? 2 : 3
  const boxes = positionBoxes(guitar.tunings, set, perString, FRETS)
  return scaleExerciseTex({
    title: spec.name,
    artist: spec.artist,
    tempo: spec.tempo,
    tunings: guitar.tunings,
    capo: 0,
    program: guitar.program,
    boxes,
    boxLabels: boxes.map((_, i) => `Position ${i + 1}`),
    rhythm: spec.rhythm,
    direction: spec.direction,
    pattern: spec.pattern,
  })
}

function readSeededIds(): Set<string> {
  if (typeof localStorage === 'undefined') return new Set()
  try {
    const raw = localStorage.getItem(FACTORY_THEORY_EXERCISES_KEY)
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
    localStorage.setItem(FACTORY_THEORY_EXERCISES_KEY, JSON.stringify([...ids]))
  } catch {
    // Storage unavailable or full; ignore so loading the library still succeeds.
  }
}

export function clearFactoryTheorySeedState(): void {
  if (typeof localStorage === 'undefined') return
  localStorage.removeItem(FACTORY_THEORY_EXERCISES_KEY)
}

let inflight: Promise<MediaItem[]> | null = null

/**
 * Seed any not-yet-seeded factory theory exercises into the media library.
 * Tracks seeded ids in localStorage so a user who deletes a factory exercise
 * will not have it re-added on reload, while new factory exercises added in
 * future releases are seeded automatically.
 */
export function seedFactoryTheoryExercises(
  existingItems: readonly MediaItem[],
): Promise<MediaItem[]> {
  if (typeof localStorage === 'undefined') return Promise.resolve([])
  if (inflight) return inflight

  const run = async (): Promise<MediaItem[]> => {
    const seededIds = readSeededIds()
    const pending = FACTORY_THEORY_EXERCISES.filter((spec) => !seededIds.has(spec.id))
    if (pending.length === 0) return []

    const existingById = new Set(existingItems.map((i) => i.id))
    const added: MediaItem[] = []
    const baseTime = Date.now()

    for (let i = 0; i < pending.length; i++) {
      const spec = pending[i]!
      if (existingById.has(spec.id)) {
        seededIds.add(spec.id)
        continue
      }
      const tex = buildFactoryExerciseTex(spec)
      const blob = new Blob([tex], { type: 'text/plain' })
      const hash = await hashFile(blob)
      const item: MediaItem = {
        id: spec.id,
        kind: 'score',
        name: spec.name,
        artist: spec.artist,
        fileName: spec.fileName,
        mime: 'text/plain',
        size: blob.size,
        // Preserve catalog order when sortItems orders newest first.
        addedAt: baseTime + (pending.length - 1 - i),
        duration: 0,
        peaks: [],
        practice: { ...DEFAULT_PRACTICE },
        markers: [],
        tags: [THEORY_TAG, FACTORY_TAG],
        info: { tempo: spec.tempo, key: spec.key },
        ...(hash ? { hash } : {}),
      }
      await saveMediaFile(item.id, blob)
      await saveMedia(item)
      added.push(item)
      seededIds.add(spec.id)
    }

    writeSeededIds(seededIds)
    return added
  }

  inflight = run().finally(() => {
    inflight = null
  })
  return inflight
}
