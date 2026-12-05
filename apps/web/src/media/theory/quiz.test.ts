import { describe, expect, it } from 'vitest'

import {
  checkNote,
  degreeChallenge,
  emptyScore,
  noteAnswers,
  noteChallenge,
  record,
  type Rng,
} from './quiz'

const STANDARD = [64, 59, 55, 50, 45, 40]

/** A small deterministic generator. */
function seeded(seed: number): Rng {
  let s = seed
  return () => {
    s = (s * 1664525 + 1013904223) % 4294967296
    return s / 4294967296
  }
}

describe('note quiz', () => {
  it('accepts exactly the frets that sound the asked note', () => {
    const c = { string: 2, stringName: 'A', pc: 2, name: 'D' } // D on the A string
    expect(checkNote(STANDARD, c, 5)).toBe(true)
    expect(checkNote(STANDARD, c, 17)).toBe(true)
    expect(checkNote(STANDARD, c, 6)).toBe(false)
    expect(noteAnswers(STANDARD, c, 22)).toEqual([5, 17])
  })
  it('asks about real strings and avoids repeating the last question', () => {
    const rng = seeded(7)
    let last = noteChallenge(STANDARD, rng)
    for (let i = 0; i < 100; i++) {
      const next = noteChallenge(STANDARD, rng, last)
      expect(next.string).toBeGreaterThanOrEqual(1)
      expect(next.string).toBeLessThanOrEqual(6)
      expect(next.string === last.string && next.pc === last.pc).toBe(false)
      expect(noteAnswers(STANDARD, next, 12).length).toBeGreaterThan(0)
      last = next
    }
  })
  it('works on a bass', () => {
    const c = noteChallenge([43, 38, 33, 28], seeded(3))
    expect(c.string).toBeLessThanOrEqual(4)
  })
})

describe('degree quiz', () => {
  it('always includes the right answer among four distinct options', () => {
    const rng = seeded(11)
    for (let i = 0; i < 200; i++) {
      const q = degreeChallenge(rng)
      expect(q.options).toHaveLength(4)
      expect(new Set(q.options).size).toBe(4)
      expect(q.options).toContain(q.answer)
    }
  })
  it('spells the answer by letter (♭3 of A is C, 5 of B♭ is F)', () => {
    const seen = new Map<string, string>()
    const rng = seeded(5)
    for (let i = 0; i < 500; i++) {
      const q = degreeChallenge(rng)
      seen.set(`${q.root} ${q.degree}`, q.answer)
    }
    expect(seen.get('A ♭3')).toBe('C')
    expect(seen.get('B♭ 5')).toBe('F')
    expect(seen.get('D♭ 7')).toBe('C')
  })
})

describe('score', () => {
  it('tracks streaks and the best streak', () => {
    let s = emptyScore()
    for (const ok of [true, true, false, true]) s = record(s, ok)
    expect(s).toEqual({ right: 3, total: 4, streak: 1, best: 2 })
  })
})
