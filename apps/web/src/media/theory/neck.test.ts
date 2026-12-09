import { describe, expect, it } from 'vitest'

import { cagedBoxes, pitchSet } from './neck'

describe('CAGED shapes (issue #522)', () => {
  const STD = [64, 59, 55, 50, 45, 40]
  const cMajor = pitchSet(
    0,
    [0, 2, 4, 5, 7, 9, 11].map((p, i) => ({ pc: p, label: String(i + 1) })),
  )

  it('places the five shapes of C major up the neck', () => {
    const boxes = cagedBoxes(STD, cMajor, 0, 22)
    expect(boxes.map((b) => b.shape)).toEqual(['C', 'A', 'G', 'E', 'D'])
    const range = (i: number) => {
      const f = boxes[i]!.notes.map((n) => n.fret)
      return [Math.min(...f), Math.max(...f)]
    }
    expect(range(0)).toEqual([0, 3])
    expect(range(3)).toEqual([7, 10])
  })

  it('plays each pitch once per shape', () => {
    const open = [0, 40, 45, 50, 55, 59, 64]
    for (const b of cagedBoxes(STD, cMajor, 0, 22)) {
      const pitches = b.notes.map((n) => open[n.string]! + n.fret)
      expect(new Set(pitches).size).toBe(pitches.length)
    }
  })

  it('needs a standard-shaped six-string neck', () => {
    expect(cagedBoxes([43, 38, 33, 28], cMajor, 0, 22)).toEqual([])
  })
})
