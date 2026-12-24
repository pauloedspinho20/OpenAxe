// @vitest-environment jsdom
import { importer, Settings } from '@coderline/alphatab'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import type { MediaItem } from '../mediaDb'
import { FACTORY_TAG, THEORY_TAG } from '../mediaViews'
import { sortItems } from '../library'
import { scaleById, scaleNotes } from './scales'
import { buildFactoryExerciseTex } from './factoryExerciseTex'
import {
  clearFactoryTheorySeedState,
  FACTORY_THEORY_EXERCISES,
  FACTORY_THEORY_EXERCISES_KEY,
  seedFactoryTheoryExercises,
} from './factoryExercises'

const saveMediaMock = vi.fn(async (_item: MediaItem) => {})
const saveMediaFileMock = vi.fn(async (_id: string, _blob: Blob) => {})

vi.mock('../mediaDb', async () => {
  const actual = await vi.importActual<typeof import('../mediaDb')>('../mediaDb')
  return {
    ...actual,
    saveMedia: (item: MediaItem) => saveMediaMock(item),
    saveMediaFile: (id: string, blob: Blob) => saveMediaFileMock(id, blob),
  }
})

function parse(tex: string) {
  const imp = new importer.AlphaTexImporter()
  imp.initFromString(tex, new Settings())
  return imp.readScore()
}

describe('factory theory exercises', () => {
  beforeEach(() => {
    localStorage.clear()
    saveMediaMock.mockClear()
    saveMediaFileMock.mockClear()
  })

  afterEach(() => {
    localStorage.clear()
  })

  it('defines A Minor Pentatonic and C Ionian Major Scale in order', () => {
    expect(FACTORY_THEORY_EXERCISES.map((e) => e.name)).toEqual([
      'A Minor Pentatonic',
      'C Ionian Major Scale',
    ])
  })

  it('generates valid AlphaTex scores with position sections and strictly in-scale notes', () => {
    const open = [0, 40, 45, 50, 55, 59, 64]
    const expectedSections: Record<string, number> = {
      'factory:theory:a-minor-pentatonic': 5,
      'factory:theory:c-ionian-major': 7,
    }

    for (const spec of FACTORY_THEORY_EXERCISES) {
      const tex = buildFactoryExerciseTex(spec)
      const score = parse(tex)
      expect(score.title).toBe(spec.name)
      expect(score.artist).toBe(spec.artist)
      expect(score.tempo).toBe(spec.tempo)

      const sections = score.masterBars.map((b) => b.section?.text).filter((s): s is string => !!s)
      expect(sections).toEqual(
        Array.from({ length: expectedSections[spec.id]! }, (_, i) => `Position ${i + 1}`),
      )

      const allowed = new Set(scaleNotes(spec.root, scaleById(spec.scaleId)!).map((n) => n.pc))
      const beats = score.tracks[0]!.staves[0]!.bars.flatMap((b) => b.voices[0]!.beats)
      const sounding = beats.flatMap((b) => b.notes.map((n) => open[n.string]! + n.fret))
      expect(sounding.length).toBeGreaterThanOrEqual(expectedSections[spec.id]! * 10)
      expect(sounding.every((p) => allowed.has(p % 12))).toBe(true)
    }
  })

  it('seeds both exercises once, preserves order, and never re-seeds deleted exercises', async () => {
    const first = await seedFactoryTheoryExercises([])
    expect(first).toHaveLength(2)
    expect(sortItems(first).map((i) => i.name)).toEqual([
      'A Minor Pentatonic',
      'C Ionian Major Scale',
    ])
    for (const item of first) {
      expect(item.kind).toBe('score')
      expect(item.tags).toEqual([THEORY_TAG, FACTORY_TAG])
      expect(item.info?.tempo).toBe(90)
    }
    expect(saveMediaMock).toHaveBeenCalledTimes(2)
    expect(saveMediaFileMock).toHaveBeenCalledTimes(2)
    expect(localStorage.getItem(FACTORY_THEORY_EXERCISES_KEY)).toBeTruthy()

    // Even if the user deletes all items from the library, reloading does not re-seed them.
    const second = await seedFactoryTheoryExercises([])
    expect(second).toEqual([])
    expect(saveMediaMock).toHaveBeenCalledTimes(2)

    // After a factory reset clears the seed state, they seed again.
    clearFactoryTheorySeedState()
    const third = await seedFactoryTheoryExercises([])
    expect(third).toHaveLength(2)
    expect(saveMediaMock).toHaveBeenCalledTimes(4)
  })
  it('keeps the library working when the generator does not load, and adds them next time', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    vi.resetModules()
    vi.doMock('./factoryExerciseTex', () => {
      throw new Error('offline')
    })
    const offline = await import('./factoryExercises')
    await expect(offline.seedFactoryTheoryExercises([])).resolves.toEqual([])

    vi.doUnmock('./factoryExerciseTex')
    vi.resetModules()
    const online = await import('./factoryExercises')
    await expect(online.seedFactoryTheoryExercises([])).resolves.toHaveLength(2)
  })
})
