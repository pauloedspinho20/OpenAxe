import { describe, expect, it } from 'vitest'

import { EAR_CHORDS, earQuestion, INTERVALS } from './ear'

/** A repeatable random source. */
const seq = (...xs: number[]) => {
  let i = 0
  return () => xs[i++ % xs.length]!
}

describe('earQuestion (issue #522)', () => {
  it('asks an interval: two notes the right distance apart, then together', () => {
    const q = earQuestion('intervals', seq(0, 6 / 12))
    expect(q.answer).toBe('P5')
    const [a, b, both] = q.steps
    expect(b!.notes[0]! - a!.notes[0]!).toBe(7)
    expect(both!.notes).toEqual([a!.notes[0], b!.notes[0]])
    expect(q.choices).toHaveLength(INTERVALS.length)
    expect(q.choices).toContain(q.answer)
  })

  it('asks a chord quality from its notes', () => {
    for (let k = 0; k < EAR_CHORDS.length; k++) {
      const q = earQuestion('chords', seq(0.5, (k + 0.5) / EAR_CHORDS.length))
      const chord = q.steps.at(-1)!.notes
      expect(chord.map((n) => n - chord[0]!)).toEqual(EAR_CHORDS[k]!.intervals)
      expect(q.answer).toBe(EAR_CHORDS[k]!.label)
      expect(q.choices).toContain(q.answer)
    }
  })

  it('keeps roots in a comfortable range', () => {
    for (const r of [0, 0.5, 0.999]) {
      const low = earQuestion('intervals', seq(r, 0)).steps[0]!.notes[0]!
      expect(low).toBeGreaterThanOrEqual(43)
      expect(low).toBeLessThanOrEqual(55)
    }
  })
})
