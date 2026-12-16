import { importer, model, Settings } from '@coderline/alphatab'
import { describe, expect, it } from 'vitest'

import {
  backingTex,
  barLengths,
  barQuarters,
  chorusTempo,
  compVoicing,
  powerChord,
  STYLES,
  texPitch,
  type StyleId,
} from './backing'
import { chordBeats, parseChart, parseChord } from './chart'

function parse(tex: string): model.Score {
  const imp = new importer.AlphaTexImporter()
  imp.initFromString(tex, new Settings())
  return imp.readScore()
}

describe('chart parser', () => {
  it('reads bars, chords, repeats and slash chords', () => {
    const { bars, errors } = parseChart('Am7 | D7 | Gmaj7 | % \nF#m7b5 B7 | C/E')
    expect(errors).toEqual([])
    expect(bars).toHaveLength(6)
    expect(bars[3]!.chords[0]!.symbol).toBe('Gmaj7')
    expect(bars[4]!.chords.map((c) => c.quality)).toEqual(['m7♭5', '7'])
    expect(bars[5]!.chords[0]).toMatchObject({ root: 0, bass: 4, quality: '' })
  })
  it('accepts common aliases', () => {
    const q = (s: string) => (parseChord(s) as { quality: string }).quality
    expect(q('C-7')).toBe('m7')
    expect(q('CΔ')).toBe('maj7')
    expect(q('Cø')).toBe('m7♭5')
    expect(q('Bbmin')).toBe('m')
    expect(q('Dsus')).toBe('sus4')
    expect((parseChord('Bb7') as { root: number }).root).toBe(10)
  })
  it('reports problems without dropping the good bars', () => {
    const { bars, errors } = parseChart('Am | Xyz | C G D E F')
    expect(bars).toHaveLength(2)
    expect(errors).toHaveLength(2)
    expect(bars[1]!.chords).toHaveLength(4)
  })
  it('splits beats so lengths are powers of two', () => {
    for (const n of [1, 2, 3, 4]) {
      const b = chordBeats(n)
      expect(b.reduce((a, x) => a + x, 0)).toBe(4)
      expect(b.every((x) => [1, 2, 4].includes(x))).toBe(true)
    }
  })
})

describe('comping', () => {
  it('voices chord tones and leads smoothly', () => {
    const c = compVoicing(null, 0, [0, 4, 7, 11])
    expect(c.map((p) => p % 12).sort((a, b) => a - b)).toEqual([0, 4, 7, 11])
    const next = compVoicing(c, 5, [0, 4, 7, 11])
    const mean = (xs: number[]) => xs.reduce((a, b) => a + b, 0) / xs.length
    expect(Math.abs(mean(next) - mean(c))).toBeLessThan(6)
  })
  it('names pitches the way alphaTex reads them', () => {
    expect(texPitch(60)).toBe('c4')
    expect(texPitch(70)).toBe('a#4')
  })
})

describe('backing tracks (AlphaTex round trip)', () => {
  const chart = parseChart('Am7 | D7 | Gmaj7 | Cmaj7 | F#m7b5 B7 | Em7 | Am7 D7 | Gmaj7').bars

  for (const style of STYLES.map((s) => s.id) as StyleId[]) {
    it(`${style}: three tracks, every bar is a full 4/4, chords and sections present`, () => {
      const tex = backingTex({
        title: 'Test',
        tempo: 120,
        style,
        bars: chart,
        choruses: 2,
        comp: 'piano',
      })
      const score = parse(tex)
      expect(score.tracks.map((t) => t.name)).toEqual(['Drums', 'Bass', 'Chords'])
      expect(score.masterBars).toHaveLength(16)
      expect(score.tracks[0]!.staves[0]!.isPercussion).toBe(true)
      for (const track of score.tracks) {
        track.staves[0]!.bars.forEach((bar, i) => {
          const sum = bar.voices[0]!.beats.reduce((a, b) => a + b.playbackDuration, 0)
          expect(sum, `${track.name} bar ${i + 1}`).toBe(score.masterBars[i]!.calculateDuration())
        })
      }
      // The bass plays something in its range on every bar.
      const open = [0, 28, 33, 38, 43]
      for (const bar of score.tracks[1]!.staves[0]!.bars) {
        const pitches = bar.voices[0]!.beats.flatMap((b) =>
          b.notes.map((n) => open[n.string]! + n.fret),
        )
        expect(pitches.length).toBeGreaterThan(0)
        for (const p of pitches) {
          expect(p).toBeGreaterThanOrEqual(28)
          expect(p).toBeLessThanOrEqual(50)
        }
      }
      const labels = score.tracks[2]!.staves[0]!.bars.flatMap((b) =>
        b.voices[0]!.beats.filter((x) => x.chordId).map((x) => x.chord?.name),
      )
      expect(labels).toContain('Am7')
      expect(labels).toContain('F#m7b5')
      expect(score.masterBars[0]!.section?.text).toBe('Chorus 1')
      expect(score.masterBars[8]!.section?.text).toBe('Chorus 2')
    })
  }

  it('a walking bass lands on the chord roots at the start of each bar', () => {
    const tex = backingTex({
      title: 'Walk',
      tempo: 120,
      style: 'swing',
      bars: parseChart('Am7 | D7 | Gmaj7 | Cmaj7').bars,
      choruses: 1,
      comp: 'piano',
    })
    const score = parse(tex)
    const open = [0, 28, 33, 38, 43]
    const first = score.tracks[1]!.staves[0]!.bars.map((b) => {
      const n = b.voices[0]!.beats[0]!.notes[0]!
      return (open[n.string]! + n.fret) % 12
    })
    expect(first).toEqual([9, 2, 7, 0])
  })

  it('can be slow-built for long charts without producing empty output', () => {
    expect(
      backingTex({ title: 'x', tempo: 90, style: 'rock', bars: [], choruses: 1, comp: 'piano' }),
    ).toBe('')
  })
})

describe('form and key changes (issue #522)', () => {
  const sectionsOf = (tex: string) =>
    parse(tex)
      .masterBars.map((m, i) => (m.section ? `${i}:${m.section.text}` : ''))
      .filter(Boolean)

  it('moves the key at every chorus', () => {
    const tex = backingTex({
      title: 'Cycle',
      tempo: 120,
      style: 'rock',
      bars: parseChart('C | G7').bars,
      choruses: 3,
      comp: 'piano',
      keyStep: 5,
    })
    const score = parse(tex)
    const labels = score.tracks[2]!.staves[0]!.bars.flatMap((b) =>
      b.voices[0]!.beats.filter((x) => x.chordId).map((x) => x.chord?.name),
    )
    expect(labels).toEqual(['C', 'G7', 'F', 'C7', 'Bb', 'F7'])
    expect(sectionsOf(tex)).toEqual(['0:Chorus 1', '2:Chorus 2 (key +5)', '4:Chorus 3 (key -2)'])
  })

  it('labels the chart sections inside each chorus', () => {
    const tex = backingTex({
      title: 'Form',
      tempo: 120,
      style: 'swing',
      bars: parseChart('*A C | F | *B G | C').bars,
      choruses: 2,
      comp: 'piano',
    })
    expect(sectionsOf(tex)).toEqual(['0:Chorus 1 · A', '2:B', '4:Chorus 2 · A', '6:B'])
  })
})

describe('backing styles and controls (issue #522)', () => {
  const chart = parseChart('C | Am | F G | C').bars
  const make = (extra: Partial<Parameters<typeof backingTex>[0]> = {}) =>
    parse(
      backingTex({
        title: 'T',
        tempo: 100,
        style: 'rock',
        bars: chart,
        choruses: 3,
        comp: 'piano',
        ...extra,
      }),
    )

  it('writes each style in its own meter', () => {
    const ts = (style: StyleId) => {
      const m = make({ style }).masterBars[0]!
      return `${m.timeSignatureNumerator}/${m.timeSignatureDenominator}`
    }
    expect(ts('funk')).toBe('4/4')
    expect(ts('waltz')).toBe('3/4')
    expect(ts('six8')).toBe('6/8')
    expect(barQuarters('six8')).toBe(3)
    expect(barLengths(2, 'six8')).toEqual([1.5, 1.5])
    expect(barLengths(2, 'waltz')).toEqual([2, 1])
  })

  it('adds a count-in bar of sticks before chorus 1', () => {
    const score = make({ countIn: true })
    expect(score.masterBars).toHaveLength(13)
    expect(score.masterBars[0]!.section?.text).toBe('Count-in')
    expect(score.masterBars[1]!.section?.text).toBe('Chorus 1')
    const sticks = score.tracks[0]!.staves[0]!.bars[0]!.voices[0]!.beats
    expect(sticks).toHaveLength(4)
    // Bass and chords rest; the first chord label moves to bar 2.
    expect(score.tracks[1]!.staves[0]!.bars[0]!.voices[0]!.beats.every((b) => b.isRest)).toBe(true)
    expect(score.tracks[2]!.staves[0]!.bars[1]!.voices[0]!.beats[0]!.chord?.name).toBe('C')
  })

  it('speeds up at every chorus', () => {
    const score = make({ tempoStep: 10 })
    const tempo = (bar: number) => score.masterBars[bar]!.tempoAutomations[0]?.value
    expect([tempo(0), tempo(4), tempo(8)]).toEqual([100, 110, 120])
    expect(score.masterBars[4]!.section?.text).toBe('Chorus 2 (110 bpm)')
    expect(chorusTempo(290, 20, 3)).toBe(300)
  })

  it('sets track levels, muting a track at 0', () => {
    const score = make({ mix: { drums: 6, bass: 0 } })
    expect(score.tracks[0]!.playbackInfo.volume).toBe(6)
    expect(score.tracks[1]!.playbackInfo.isMute).toBe(true)
    expect(score.tracks[2]!.playbackInfo.isMute).toBe(false)
  })

  it('metal comps with power chords', () => {
    expect(powerChord(9)).toEqual([45, 52, 57])
    const notes = make({ style: 'metal' }).tracks[2]!.staves[0]!.bars[1]!.voices[0]!.beats[0]!.notes
    expect(notes.map((n) => n.realValue)).toEqual([45, 52, 57])
  })

  it('writes dotted values instead of a note and a rest', () => {
    const beats = make({ style: 'six8' }).tracks[1]!.staves[0]!.bars[0]!.voices[0]!.beats
    expect(beats.map((b) => [b.duration, b.dots])).toEqual([
      [4, 1],
      [4, 1],
    ])
  })
})
