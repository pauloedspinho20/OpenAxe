// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import {
  clearFactorySetsSeedState,
  FACTORY_SETS,
  FACTORY_SETS_KEY,
  seedFactorySets,
} from './factorySets'
import { DEFAULT_PRACTICE, type MediaItem } from './mediaDb'
import type { SetList } from './setlists'
import { FACTORY_THEORY_EXERCISES } from './theory/factoryExercises'

const saveSetListMock = vi.fn(async (_set: SetList) => {})

vi.mock('./setlists', async () => {
  const actual = await vi.importActual<typeof import('./setlists')>('./setlists')
  return {
    ...actual,
    saveSetList: (set: SetList) => saveSetListMock(set),
  }
})

function stubItem(id: string): MediaItem {
  return {
    id,
    kind: 'score',
    name: id,
    artist: '',
    fileName: `${id}.atex`,
    mime: 'text/plain',
    size: 0,
    addedAt: 1,
    duration: 0,
    peaks: [],
    practice: { ...DEFAULT_PRACTICE },
    markers: [],
  }
}

describe('factory sets', () => {
  beforeEach(() => {
    localStorage.clear()
    saveSetListMock.mockClear()
  })

  afterEach(() => {
    localStorage.clear()
  })

  it('defines the Exercises set containing all factory theory exercises', () => {
    expect(FACTORY_SETS.map((s) => s.name)).toEqual(['Exercises'])
    expect(FACTORY_SETS[0]?.itemIds).toEqual(FACTORY_THEORY_EXERCISES.map((e) => e.id))
  })

  it('seeds the Exercises set once its items exist and does not re-seed deleted sets', async () => {
    const items = FACTORY_THEORY_EXERCISES.map((e) => stubItem(e.id))

    const first = await seedFactorySets([], items)
    expect(first.map((s) => s.name)).toEqual(['Exercises'])
    expect(first[0]!.entries.map((e) => e.itemId)).toEqual(
      FACTORY_THEORY_EXERCISES.map((e) => e.id),
    )
    expect(saveSetListMock).toHaveBeenCalledTimes(1)
    expect(localStorage.getItem(FACTORY_SETS_KEY)).toBeTruthy()

    const second = await seedFactorySets([], items)
    expect(second).toEqual([])
    expect(saveSetListMock).toHaveBeenCalledTimes(1)

    clearFactorySetsSeedState()
    const third = await seedFactorySets([], items)
    expect(third).toHaveLength(1)
  })
})
