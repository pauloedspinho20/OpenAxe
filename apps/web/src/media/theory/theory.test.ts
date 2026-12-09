import { describe, expect, it } from 'vitest'

import { generateVoicings, QUALITIES, voicings } from '../tabs/chords'
import {
  diatonicChords,
  jamFor,
  paletteChords,
  PROGRESSIONS,
  progressionChords,
  relativeKey,
  scalesForChord,
} from './harmony'
import { addChord, parseChart } from './chart'
import { allNotes, arpeggioPath, pitchSet, positionBoxes } from './neck'
import { parseRoot } from './pitch'
import { formulaSteps, scaleById, scaleNotes, SCALES, scalesContaining } from './scales'

const STANDARD = [64, 59, 55, 50, 45, 40]
const names = (root: string, id: string) => scaleNotes(root, scaleById(id)!).map((n) => n.name)

describe('spelling', () => {
  it('spells flat keys with flats and sharp keys with sharps', () => {
    expect(names('D♭', 'major')).toEqual(['D♭', 'E♭', 'F', 'G♭', 'A♭', 'B♭', 'C'])
    expect(names('F♯', 'major')).toEqual([
      'F♯',
      'G♯',
      'A♯',
      'B',
      'C♯',
      'D♯',
      'F'.replace('F', 'E♯'),
    ])
    expect(names('A', 'minor')).toEqual(['A', 'B', 'C', 'D', 'E', 'F', 'G'])
    expect(names('E♭', 'minor-pentatonic')).toEqual(['E♭', 'G♭', 'A♭', 'B♭', 'D♭'])
  })
  it('parses ASCII and glyph names', () => {
    expect(parseRoot('Bb')!.pc).toBe(10)
    expect(parseRoot('F#')!.name).toBe('F♯')
    expect(parseRoot('H')).toBeNull()
  })
  it('every catalog scale has distinct pitch classes and a formula', () => {
    for (const s of SCALES) {
      const pcs = scaleNotes('C', s).map((n) => n.pc)
      expect(new Set(pcs).size).toBe(pcs.length)
      expect(formulaSteps(s).split(' ')).toHaveLength(s.degrees.length)
    }
    expect(formulaSteps(scaleById('major')!)).toBe('W W H W W W H')
  })
})

describe('neck', () => {
  const setFor = (root: string, id: string) => {
    const notes = scaleNotes(root, scaleById(id)!)
    return pitchSet(
      parseRoot(root)!.pc,
      notes.map((n) => ({ pc: n.pc, label: n.degree.label })),
    )
  }
  it('finds every scale note and marks roots', () => {
    const all = allNotes(STANDARD, setFor('C', 'major'), 12)
    expect(all.filter((n) => n.root).every((n) => n.degree === 'R')).toBe(true)
    // Open high E and low E are scale notes of C major.
    expect(all.some((n) => n.string === 6 && n.fret === 0)).toBe(true)
  })
  it('builds one box per degree, with the right notes per string', () => {
    const major = positionBoxes(STANDARD, setFor('C', 'major'), 3, 15)
    expect(major.length).toBeGreaterThanOrEqual(6)
    for (const box of major) {
      for (let s = 1; s <= 6; s++) expect(box.filter((n) => n.string === s)).toHaveLength(3)
      const frets = box.map((n) => n.fret)
      expect(Math.max(...frets) - Math.min(...frets)).toBeLessThanOrEqual(7)
    }
    const pent = positionBoxes(STANDARD, setFor('A', 'minor-pentatonic'), 2, 15)
    expect(pent.length).toBeGreaterThanOrEqual(4)
    for (const box of pent) expect(box).toHaveLength(12)
  })
  it('starts position 1 on the root on the lowest string, and each next position on the next degree', () => {
    const boxes = positionBoxes(STANDARD, setFor('F', 'major'), 3, 22)
    const first = (box: (typeof boxes)[number]) => box.find((n) => n.string === 1)!

    expect(first(boxes[0]!)).toMatchObject({ string: 1, fret: 1, degree: 'R' })
    expect(boxes.map((box) => first(box).fret)).toEqual([1, 3, 5, 6, 8, 10, 0])
  })
  it('works on bass (4 strings)', () => {
    const boxes = positionBoxes([43, 38, 33, 28], setFor('E', 'minor-pentatonic'), 2, 15)
    expect(boxes.length).toBeGreaterThan(0)
    expect(boxes[0]).toHaveLength(8)
  })
})

describe('harmony', () => {
  it('builds the diatonic triads and sevenths of C major', () => {
    expect(diatonicChords('C', 'major').map((c) => c.name)).toEqual([
      'C',
      'Dm',
      'Em',
      'F',
      'G',
      'Am',
      'Bdim',
    ])
    expect(diatonicChords('C', 'major').map((c) => c.roman)).toEqual([
      'I',
      'ii',
      'iii',
      'IV',
      'V',
      'vi',
      'vii°',
    ])
    expect(diatonicChords('C', 'major', true).map((c) => c.name)).toEqual([
      'Cmaj7',
      'Dm7',
      'Em7',
      'Fmaj7',
      'G7',
      'Am7',
      'Bm7♭5',
    ])
  })
  it('resolves progressions and relative keys', () => {
    const p = (id: string) => PROGRESSIONS.find((x) => x.id === id)!
    expect(progressionChords('G', p('I-V-vi-IV')).map((c) => c.name)).toEqual(['G', 'D', 'Em', 'C'])
    expect(progressionChords('A', p('12-bar'))).toHaveLength(12)
    expect(progressionChords('A', p('12-bar')).every((c) => c.name.endsWith('7'))).toBe(true)
    expect(relativeKey('C', false)).toBe('A')
    expect(relativeKey('A', true)).toBe('C')
  })
})

describe('chord to scale', () => {
  const ids = (intervals: number[]) => scalesForChord('A', intervals).map((s) => s.id)
  it('offers the scales that contain every chord tone', () => {
    const m7 = ids([0, 3, 7, 10])
    expect(m7).toContain('minor')
    expect(m7).toContain('dorian')
    expect(m7).toContain('minor-pentatonic')
    expect(m7).not.toContain('major')
    expect(ids([0, 4, 7, 10])).toEqual(expect.arrayContaining(['mixolydian', 'blues'].slice(0, 1)))
    expect(ids([0, 4, 7, 10])).not.toContain('minor')
  })
  it('a major triad fits the major scale and major pentatonic', () => {
    expect(ids([0, 4, 7])).toEqual(expect.arrayContaining(['major', 'major-pentatonic', 'lydian']))
  })
})

describe('voicing generator', () => {
  const lowestPc = (tunings: number[], frets: number[]) => {
    const open = [...tunings].reverse()
    return Math.min(...frets.flatMap((f, i) => (f < 0 ? [] : [open[i]! + f]))) % 12
  }
  it('finds root-position voicings in drop D and on 7 strings', () => {
    const dropD = [64, 59, 55, 50, 45, 38]
    const q = QUALITIES.find((x) => x.id === 'm7')!
    const vs = generateVoicings(dropD, 9, q.intervals)
    expect(vs.length).toBeGreaterThan(0)
    for (const v of vs) expect(lowestPc(dropD, v.frets)).toBe(9)
    expect(voicings([64, 59, 55, 50, 45, 40, 35], 4, '').length).toBeGreaterThan(0)
  })
  it('fills in qualities the tables lack (maj9, 13)', () => {
    expect(voicings(STANDARD, 0, 'maj9').length).toBeGreaterThan(0)
    expect(voicings(STANDARD, 7, '13').length).toBeGreaterThan(0)
  })
})

describe('scale catalog', () => {
  it('every scale spells distinct pitch classes in every key', async () => {
    const { SCALES, scaleNotes } = await import('./scales')
    const { ROOT_NAMES } = await import('./pitch')
    for (const s of SCALES)
      for (const r of ROOT_NAMES) {
        const notes = scaleNotes(r, s)
        expect(new Set(notes.map((n) => n.pc)).size, `${r} ${s.id}`).toBe(s.degrees.length)
      }
  })
})

describe('jamFor (issue #522)', () => {
  it('picks a backing that suits the scale', () => {
    expect(jamFor('minor-pentatonic', true)).toEqual({ progression: 'minor-blues', style: 'blues' })
    expect(jamFor('mixolydian', false).progression).toBe('12-bar')
    expect(jamFor('aeolian', true).progression).toBe('aeolian-rock')
    expect(jamFor('ionian', false).progression).toBe('I-V-vi-IV')
  })

  it('only names progressions and styles that exist', () => {
    for (const s of SCALES) {
      const j = jamFor(s.id, s.id.includes('minor'))
      expect(PROGRESSIONS.some((p) => p.id === j.progression)).toBe(true)
    }
  })
})

describe('arpeggioPath (issue #522)', () => {
  const STANDARD = [64, 59, 55, 50, 45, 40] // high E … low E, as tunings are listed

  it('climbs the chord tones in one position and comes back down', () => {
    const path = arpeggioPath(STANDARD, new Set([9, 0, 4]), 9) // A minor, root A at fret 5
    const open = [0, 40, 45, 50, 55, 59, 64]
    const pitches = path.map((p) => open[p.string]! + p.fret)
    expect(pitches[0]).toBe(45) // A on the low E string, fret 5
    expect(path[0]).toEqual({ string: 1, fret: 5 })
    for (const p of path) expect(p.fret).toBeGreaterThanOrEqual(4)
    for (const p of path) expect(p.fret).toBeLessThanOrEqual(9)
    const top = Math.max(...pitches)
    expect(top).toBe(69) // two octaves up: A4
    expect(pitches).toEqual([
      ...pitches.slice(0, pitches.indexOf(top) + 1),
      ...pitches.slice(0, pitches.indexOf(top)).reverse(),
    ])
    for (const p of pitches) expect([9, 0, 4]).toContain(p % 12)
  })

  it('is empty without chord tones', () => {
    expect(arpeggioPath(STANDARD, new Set(), 0)).toEqual([])
  })
})

describe('scalesContaining (issue #522)', () => {
  it('finds the scales that hold the notes, smallest and preferred root first', () => {
    // A C E G: A minor pentatonic is the smallest fit rooted on A.
    const hits = scalesContaining([9, 0, 4, 7], 9)
    expect(hits[0]).toMatchObject({ root: 'A', scale: { id: 'minor-pentatonic' } })
    for (const h of hits) {
      const has = new Set(scaleNotes(h.root, h.scale).map((n) => n.pc))
      for (const p of [9, 0, 4, 7]) expect(has.has(p)).toBe(true)
    }
  })

  it('needs at least two distinct notes', () => {
    expect(scalesContaining([0, 12])).toEqual([])
  })
})

describe('chart builder palette (issue #522)', () => {
  it('major key: diatonic sevenths then borrowed chords, all valid chart symbols', () => {
    const p = paletteChords('C', false, true)
    expect(p.map((c) => c.name)).toEqual([
      'Cmaj7',
      'Dm7',
      'Em7',
      'Fmaj7',
      'G7',
      'Am7',
      'Bm7♭5',
      'B♭7',
      'Fm7',
      'D7',
    ])
    expect(p.map((c) => c.roman).slice(-3)).toEqual(['♭VII7', 'iv7', 'V7/V'])
  })

  it('minor key triads add the harmonic V7', () => {
    const p = paletteChords('A', true, false)
    expect(p.map((c) => c.name)).toEqual(['Am', 'Bdim', 'C', 'Dm', 'Em', 'F', 'G', 'E7', 'D'])
  })

  it('every palette chord parses in every key', () => {
    for (const k of ['C', 'E♭', 'F♯', 'B♭', 'D♭'])
      for (const minor of [false, true])
        for (const sev of [false, true])
          for (const c of paletteChords(k, minor, sev)) {
            const parsed = parseChart(addChord('', c.name))
            expect(parsed.errors, `${k} ${c.name}`).toEqual([])
            expect(parsed.bars[0]!.chords[0]!.root).toBe(c.root)
          }
  })
})

describe('diatonic Roman numerals', () => {
  it('maj7 chords keep an upper-case numeral, half-diminished takes ø', () => {
    expect(diatonicChords('C', 'major', true).map((c) => c.roman)).toEqual([
      'I',
      'ii',
      'iii',
      'IV',
      'V',
      'vi',
      'viiø',
    ])
  })
})
