import { describe, expect, it } from 'vitest'

import { generatedToDelete } from './cleanup'

const item = (id: string, addedAt: number, extra: object = {}) => ({
  id,
  addedAt,
  tags: ['theory'],
  ...extra,
})

describe('generated-file clean-up (issue #522)', () => {
  const items = [
    item('a', 1),
    item('b', 2, { favorite: true }),
    item('c', 3, { status: 'learning' }),
    item('d', 4, { runs: [{}] }),
    item('e', 5),
    item('f', 6),
    { id: 'song', addedAt: 0, tags: [] },
  ]

  it('keeps the newest N, never starred, tracked or practised items', () => {
    expect(generatedToDelete(items, 2)).toEqual(['a'])
    expect(generatedToDelete(items, 1)).toEqual(['e', 'a'])
  })

  it('"delete all" still spares the ones you care about, and leaves songs alone', () => {
    expect(generatedToDelete(items, 0).sort()).toEqual(['a', 'e', 'f'])
  })

  it('never deletes factory theory exercises', () => {
    const withFactory = [
      ...items,
      { id: 'factory:theory:a-minor-pentatonic', addedAt: 10, tags: ['theory', 'factory'] },
    ]
    expect(generatedToDelete(withFactory, 0).sort()).toEqual(['a', 'e', 'f'])
  })

  it('nothing to do when there are fewer than N', () => {
    expect(generatedToDelete(items, 25)).toEqual([])
  })
})
