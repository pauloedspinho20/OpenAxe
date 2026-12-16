import { describe, expect, it } from 'vitest'

import { openPitches } from '../tabs/fretboard'
import { familiesFor, familyVoicings, place } from './voicings'

const STD = [64, 59, 55, 50, 45, 40] // alphaTab order, highest first
const open = openPitches(STD)
const sounding = (frets: number[]) =>
  frets.flatMap((f, i) => (f < 0 ? [] : [open[i + 1]! + f])).sort((a, b) => a - b)
const pcs = (frets: number[]) => sounding(frets).map((p) => ((p % 12) + 12) % 12)

const CMAJ7 = [0, 4, 7, 11]

describe('voicing families (issue #522)', () => {
  it('places notes ascending within a four-fret span', () => {
    const f = place(open, [2, 3, 4], [0, 4, 7], 15)!
    expect(f).toEqual([3, 2, 0]) // C on A3, E on D2, G open
  })

  it('never mixes open strings with a shape high up the neck', () => {
    for (const fam of ['drop2', 'drop3', 'shell', 'triads'] as const)
      for (let root = 0; root < 12; root++)
        for (const v of familyVoicings(fam, STD, root, [0, 4, 7, 11])) {
          const used = v.frets.filter((f) => f >= 0)
          expect(Math.max(...used) - Math.min(...used), v.shape).toBeLessThanOrEqual(4)
        }
  })

  it('drop 2: every inversion, the right notes in the right order', () => {
    const v = familyVoicings('drop2', STD, 0, CMAJ7)
    expect(v.length).toBeGreaterThanOrEqual(8)
    const root = v.find((x) => x.shape.startsWith('Drop 2, root position · strings 4–1'))!
    // Close C E G B -> drop the G: G C E B.
    expect(pcs(root.frets)).toEqual([7, 0, 4, 11])
    for (const x of v) {
      expect(x.frets.filter((f) => f >= 0)).toHaveLength(4)
      // Adjacent strings.
      const used = x.frets.flatMap((f, i) => (f < 0 ? [] : [i]))
      expect(used.at(-1)! - used[0]!).toBe(3)
    }
  })

  it('drop 3 skips one string above the bass', () => {
    const v = familyVoicings('drop3', STD, 0, CMAJ7)
    const root = v.find((x) => x.shape.startsWith('Drop 3, root position'))!
    // Close C E G B -> drop the E: E C G B.
    expect(pcs(root.frets)).toEqual([4, 0, 7, 11])
    const used = root.frets.flatMap((f, i) => (f < 0 ? [] : [i]))
    expect(used[1]! - used[0]!).toBe(2)
  })

  it('shells are root, 3rd and 7th', () => {
    const v = familyVoicings('shell', STD, 7, [0, 4, 7, 10]) // G7
    expect(v.length).toBeGreaterThanOrEqual(2)
    for (const x of v) expect(new Set(pcs(x.frets))).toEqual(new Set([7, 11, 5]))
    expect(pcs(v.find((x) => x.shape.includes('R–7–3'))!.frets)[0]).toBe(7)
  })

  it('triads in each inversion on each string set', () => {
    const v = familyVoicings('triads', STD, 9, [0, 3, 7]) // Am
    expect(v).toHaveLength(12)
    const first = v.find((x) => x.shape.startsWith('1st inversion'))!
    expect(pcs(first.frets)[0]).toBe(0) // C in the bass
  })

  it('offers the families a chord can take', () => {
    expect(familiesFor([0, 4, 7])).toEqual(['common', 'triads'])
    expect(familiesFor(CMAJ7)).toEqual(['common', 'drop2', 'drop3', 'shell', 'triads'])
    expect(familiesFor([0, 4, 7, 10, 14])).toEqual(['common', 'shell', 'triads'])
  })
})
