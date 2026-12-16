import { describe, expect, it } from 'vitest'

import {
  addChord,
  addMark,
  chartSeconds,
  nextSection,
  parseChart,
  parseChord,
  removeLast,
  transposeChart,
} from './chart'
import { PROGRESSIONS, progressionChords } from './harmony'
import { chartText } from './chart'

describe('chart transposition', () => {
  it('moves roots and slash basses and keeps the layout', () => {
    expect(transposeChart('Am7 | D7 | Gmaj7/B\n| %', 2)).toBe('Bm7 | E7 | Amaj7/Db\n| %')
    expect(transposeChart('C | F#m7b5 B7', -1)).toBe('B | Fm7b5 Bb7')
    expect(transposeChart('[C | G]', 12)).toBe('[C | G]')
  })

  it('leaves unknown tokens alone', () => {
    expect(transposeChart('C | Hm7 | x', 1)).toBe('Db | Hm7 | x')
  })

  it('round trips through twelve semitones', () => {
    const text = 'Am7 | D7 | Gmaj7 | Cmaj7 | F#m7b5 | B7 | Em7 | Em7'
    let t = text
    for (let i = 0; i < 12; i++) t = transposeChart(t, 1)
    expect(parseChart(t).bars.map((b) => b.chords[0]!.root)).toEqual(
      parseChart(text).bars.map((b) => b.chords[0]!.root),
    )
  })

  it('estimates the length of the arrangement', () => {
    expect(chartSeconds(12, 2, 120)).toBe(48)
  })
})

describe('new chord symbols', () => {
  it.each(['C6/9', 'Cm(maj7)', 'C7b9', 'C7#5', 'C+7', 'Cmaj7#11', 'Cm11', 'C7b5', 'C69'])(
    '%s parses',
    (sym) => expect(typeof parseChord(sym)).not.toBe('string'),
  )

  it('every progression in every key parses as a chart', () => {
    for (const p of PROGRESSIONS)
      for (const k of ['C', 'E♭', 'F♯', 'A']) {
        const parsed = parseChart(chartText(progressionChords(k, p).map((c) => c.name)))
        expect(parsed.errors).toEqual([])
        expect(parsed.bars).toHaveLength(p.degrees.length)
      }
  })

  it('blues progressions apply their chord qualities', () => {
    const minor = progressionChords(
      'A',
      PROGRESSIONS.find((p) => p.id === 'minor-blues')!,
    )
    expect(minor.map((c) => c.name).slice(0, 10)).toEqual([
      'Am7',
      'Am7',
      'Am7',
      'Am7',
      'Dm7',
      'Dm7',
      'Am7',
      'Am7',
      'F7',
      'E7',
    ])
    const jazz = progressionChords(
      'F',
      PROGRESSIONS.find((p) => p.id === 'jazz-blues')!,
    )
    expect(jazz[7]!.name).toBe('D7')
    expect(jazz[8]!.name).toBe('Gm7')
  })
})

describe('form marks (issue #522)', () => {
  const roots = (text: string) =>
    parseChart(text).bars.map((b) => b.chords.map((c) => c.symbol).join(' '))

  it('plays a repeat twice', () => {
    expect(roots('{ C | F } | G')).toEqual(['C', 'F', 'C', 'F', 'G'])
  })

  it('takes the first ending once, then the second', () => {
    const p = parseChart('{ C | F | N1 G7 | G7 } | N2 Dm7 G7 | C')
    expect(p.errors).toEqual([])
    expect(p.bars.map((b) => b.chords.map((c) => c.symbol).join(' '))).toEqual([
      'C',
      'F',
      'G7',
      'G7',
      'C',
      'F',
      'Dm7 G7',
      'C',
    ])
    expect(p.bars.map((b) => b.ending ?? 0)).toEqual([0, 0, 1, 1, 0, 0, 2, 0])
  })

  it('plays three passes when two endings sit inside the repeat', () => {
    expect(roots('{ C | N1 D | N2 E } | N3 F')).toEqual(['C', 'D', 'C', 'E', 'C', 'F'])
  })

  it('a } with no { repeats from the start', () => {
    expect(roots('C | D } | E')).toEqual(['C', 'D', 'C', 'D', 'E'])
  })

  it('a } in its own bar closes the bar before', () => {
    expect(roots('{ C | D | } | E')).toEqual(['C', 'D', 'C', 'D', 'E'])
  })

  it('marks sections on the bar they start, marks alone carry to the next bar', () => {
    const p = parseChart('*A C | F | *B | Am | G')
    expect(p.errors).toEqual([])
    expect(p.bars.map((b) => b.section ?? '')).toEqual(['A', '', 'B', ''])
  })

  it('reports an unclosed repeat and plays it once', () => {
    const p = parseChart('{ C | D')
    expect(p.errors).toHaveLength(1)
    expect(p.bars).toHaveLength(2)
  })

  it('caps the played length', () => {
    const p = parseChart(`{ ${Array(100).fill('C').join(' | ')} }`)
    expect(p.bars).toHaveLength(128)
    expect(p.errors.some((e) => e.includes('128'))).toBe(true)
  })

  it('transposition leaves the marks alone', () => {
    expect(transposeChart('*A { C | N1 G } | N2 F', 2)).toBe('*A { D | N1 A } | N2 G')
  })
})

describe('building a chart by clicking', () => {
  it('adds chords as bars, four to a line', () => {
    let t = ''
    for (const c of ['C', 'Am', 'F', 'G', 'E♭maj7']) t = addChord(t, c)
    expect(t).toBe('C | Am | F | G\nEbmaj7')
  })

  it('adds to the last bar up to four chords', () => {
    let t = addChord('', 'C')
    for (const c of ['D', 'E', 'F', 'G']) t = addChord(t, c, true)
    expect(t).toBe('C D E F | G')
  })

  it('a mark waits for the next chord in the same bar', () => {
    let t = addChord('', 'C')
    t = addMark(t, 'section')
    t = addMark(t, 'repeat-start')
    t = addChord(t, 'F')
    expect(t).toBe('C | *A { F')
    expect(parseChart(t).bars.map((b) => b.section ?? '')).toEqual(['', 'A'])
  })

  it('builds a repeat with two endings that parses as written', () => {
    let t = addMark('', 'section')
    t = addMark(t, 'repeat-start')
    t = addChord(t, 'C')
    t = addMark(t, 'ending-1')
    t = addChord(t, 'G7')
    t = addMark(t, 'ending-2')
    t = addChord(t, 'C')
    expect(t).toBe('*A { C | N1 G7 } | N2 C')
    expect(parseChart(t).bars.map((b) => b.chords[0]!.symbol)).toEqual(['C', 'G7', 'C', 'C'])
  })

  it('names the next free section', () => {
    expect(nextSection('')).toBe('A')
    expect(nextSection('*A C | *B D')).toBe('C')
  })

  it('removes the last chord or mark', () => {
    expect(removeLast('C | F | G')).toBe('C | F')
    expect(removeLast('C | F G')).toBe('C | F')
    expect(removeLast('C | F }')).toBe('C | F')
    expect(removeLast('C')).toBe('')
  })
})
