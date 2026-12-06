import { describe, expect, it } from 'vitest'

import { chartSeconds, parseChart, parseChord, transposeChart } from './chart'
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
