import { describe, expect, it } from 'vitest'

import { QUALITIES } from '../tabs/chords'
import { chordToneLabels, chordToneNames, invert } from './chordTones'

const iv = (id: string) => QUALITIES.find((q) => q.id === id)!.intervals

describe('chord tones', () => {
  it('labels extensions the way chord symbols read', () => {
    expect(chordToneLabels(iv('maj9'))).toEqual(['R', '9', '3', '5', '7'])
    expect(chordToneLabels(iv('13'))).toEqual(['R', '9', '3', '5', '13', '♭7'])
    expect(chordToneLabels(iv('7♯9'))).toEqual(['R', '♯9', '3', '5', '♭7'])
    expect(chordToneLabels(iv('m7♭5'))).toEqual(['R', '♭3', '♭5', '♭7'])
    expect(chordToneLabels(iv('dim7'))).toEqual(['R', '♭3', '♭5', '♭♭7'])
    expect(chordToneLabels(iv('6'))).toEqual(['R', '3', '5', '6'])
    expect(chordToneLabels(iv('sus2'))).toEqual(['R', '2', '5'])
    expect(chordToneLabels(iv('maj7♯11'))).toEqual(['R', '3', '♯11', '5', '7'])
  })

  it('spells tones in the key of the root', () => {
    expect(chordToneNames('C', iv('m7♭5'))).toEqual(['C', 'E♭', 'G♭', 'B♭'])
    expect(chordToneNames('A', iv('maj7'))).toEqual(['A', 'C♯', 'E', 'G♯'])
    expect(chordToneNames('C', iv('dim7'))).toEqual(['C', 'E♭', 'G♭', 'B♭♭'])
    expect(chordToneNames('B♭', iv('7♯9'))).toEqual(['B♭', 'C♯', 'D', 'F', 'A♭'])
  })

  it('every quality spells without throwing', () => {
    for (const q of QUALITIES)
      expect(chordToneNames('F♯', q.intervals)).toHaveLength(q.intervals.length)
  })

  it('voices extensions above the octave', () => {
    expect(invert(iv('13'), 0)).toEqual([0, 4, 7, 10, 14, 21])
    expect(invert(iv('add9'), 0)).toEqual([0, 4, 7, 14])
    expect(invert(iv('6'), 0)).toEqual([0, 4, 7, 9])
  })

  it('inverts by moving the lowest tones up an octave', () => {
    expect(invert([0, 4, 7], 0)).toEqual([0, 4, 7])
    expect(invert([0, 4, 7], 1)).toEqual([4, 7, 12])
    expect(invert([0, 4, 7, 10], 3)).toEqual([10, 12, 16, 19])
    expect(invert([0, 4, 7], 9)).toEqual([7, 12, 16])
  })
})
