import { describe, expect, it } from 'vitest'

import { BAND_SCORES, noteAt } from './bandScores'

describe('noteAt', () => {
  const score = BAND_SCORES.tuning

  it('starts on the first note and holds it for `every` seconds', () => {
    expect(noteAt(score, 0).name).toBe('E2')
    expect(noteAt(score, score.every - 0.01).name).toBe('E2')
    expect(noteAt(score, score.every).name).toBe('A2')
  })

  it('loops back to the start after the last note', () => {
    expect(noteAt(score, score.every * score.notes.length).name).toBe('E2')
  })

  it('treats negative time as the start', () => {
    expect(noteAt(score, -5).name).toBe('E2')
  })

  it('every score plays audible notes inside the hero knob range', () => {
    for (const s of Object.values(BAND_SCORES)) {
      for (const note of s.notes) {
        expect(note.hz).toBeGreaterThanOrEqual(20)
        expect(note.hz).toBeLessThanOrEqual(2240)
      }
    }
  })
})
