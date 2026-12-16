import { importer, Settings } from '@coderline/alphatab'
import { describe, expect, it } from 'vitest'

import {
  chordSheetTex,
  pianoChordTex,
  pianoScaleTex,
  practiceOrder,
  scaleExerciseTex,
} from './generate'
import { allNotes, pitchSet, positionBoxes } from './neck'
import { parseRoot } from './pitch'
import { scaleById, scaleNotes } from './scales'

const STANDARD = [64, 59, 55, 50, 45, 40] // alphaTab: highest first

function parse(tex: string) {
  const imp = new importer.AlphaTexImporter()
  imp.initFromString(tex, new Settings())
  return imp.readScore()
}

const header = { title: 'T', tempo: 100, tunings: STANDARD, capo: 0, program: 25 }

describe('generate (AlphaTex round trip)', () => {
  it('a scale exercise parses and every note sounds a scale pitch', () => {
    const notes = scaleNotes('A', scaleById('minor-pentatonic')!)
    const set = pitchSet(
      parseRoot('A')!.pc,
      notes.map((n) => ({ pc: n.pc, label: n.degree.label })),
    )
    const boxes = positionBoxes(STANDARD, set, 2, 15)
    const tex = scaleExerciseTex({ ...header, boxes: [boxes[0]!], rhythm: 8, direction: 'updown' })
    const score = parse(tex)
    const open = [0, 40, 45, 50, 55, 59, 64]
    const beats = score.tracks[0]!.staves[0]!.bars.flatMap((b) => b.voices[0]!.beats)
    const sounding = beats.flatMap((b) => b.notes.map((n) => open[n.string]! + n.fret))
    expect(sounding.length).toBeGreaterThanOrEqual(10)
    const allowed = new Set(notes.map((n) => n.pc))
    expect(sounding.every((p) => allowed.has(p % 12))).toBe(true)
    // First note is the lowest note of the box and the run ends back on it.
    expect(sounding[0]).toBe(Math.min(...sounding))
    expect(sounding.at(-1)).toBe(sounding[0])
  })

  it('a chord sheet writes one chord per bar with its name', () => {
    const tex = chordSheetTex({
      ...header,
      chords: [
        { root: 9, quality: 'm' },
        { root: 5, quality: '' },
      ],
      style: 'strum',
    })
    const score = parse(tex)
    expect(score.masterBars).toHaveLength(2)
    const first = score.tracks[0]!.staves[0]!.bars[0]!.voices[0]!.beats[0]!
    expect(first.notes.length).toBeGreaterThanOrEqual(3)
    expect(first.chordId).toBeTruthy()
    // Low string first in the model: an Am shape's lowest sounding note is the open A.
    const open = [0, 40, 45, 50, 55, 59, 64]
    const lowest = Math.min(...first.notes.map((n) => open[n.string]! + n.fret))
    expect(lowest % 12).toBe(9)
  })

  it('works on a 7-string tuning and with a capo', () => {
    const seven = [64, 59, 55, 50, 45, 40, 35]
    const tex = chordSheetTex({
      ...header,
      tunings: seven,
      capo: 2,
      chords: [{ root: 11, quality: 'm' }],
      style: 'whole',
    })
    const score = parse(tex)
    expect(score.tracks[0]!.staves[0]!.stringTuning.tunings).toHaveLength(7)
    expect(score.tracks[0]!.staves[0]!.capo).toBe(2)
    expect(allNotes(seven, pitchSet(0, [{ pc: 0, label: '1' }]), 12).length).toBeGreaterThan(0)
  })
})

describe('piano AlphaTex', () => {
  const midis = (tex: string) =>
    parse(tex)
      .tracks[0]!.staves[0]!.bars.flatMap((b) => b.voices[0]!.beats)
      .filter((b) => !b.isEmpty && b.notes.length)
      .map((b) => b.notes.map((n) => n.realValue))

  it('a scale run climbs an octave from the root', () => {
    const tex = pianoScaleTex({
      title: 'A minor',
      tempo: 90,
      program: 0,
      rootPc: 9,
      semitones: [2, 3, 5, 7, 8, 10],
      rhythm: 8,
      direction: 'up',
    })
    const run = midis(tex).map((n) => n[0]!)
    expect(run[0]! % 12).toBe(9)
    expect(run.at(-1)! - run[0]!).toBe(12)
    expect(run).toHaveLength(8)
  })

  it('chords write their tones in every style', () => {
    for (const style of ['strum', 'arpeggio', 'whole'] as const) {
      const tex = pianoChordTex({
        title: 'Cmaj7',
        tempo: 80,
        program: 0,
        chords: [{ rootPc: 0, intervals: [0, 4, 7, 11], name: 'Cmaj7' }],
        style,
      })
      const pcs = new Set(
        midis(tex)
          .flat()
          .map((n) => n % 12),
      )
      expect([...pcs].sort((a, b) => a - b)).toEqual([0, 4, 7, 11])
    }
  })
})

describe('practice patterns', () => {
  const run = [1, 2, 3, 4, 5]
  it('plays straight runs and turns around without repeating the top', () => {
    expect(practiceOrder(run, 'up')).toEqual([1, 2, 3, 4, 5])
    expect(practiceOrder(run, 'updown')).toEqual([1, 2, 3, 4, 5, 4, 3, 2, 1])
  })
  it('plays in 3rds and in groups', () => {
    expect(practiceOrder(run, 'up', 'thirds')).toEqual([1, 3, 2, 4, 3, 5, 5])
    expect(practiceOrder(run, 'up', 'groups3')).toEqual([1, 2, 3, 2, 3, 4, 3, 4, 5])
    expect(practiceOrder(run, 'down', 'groups4')).toEqual([5, 4, 3, 2, 4, 3, 2, 1])
  })
  it('a patterned piano scale over two octaves parses', () => {
    const tex = pianoScaleTex({
      title: 'C major',
      tempo: 100,
      program: 0,
      rootPc: 0,
      semitones: [2, 4, 5, 7, 9, 11],
      rhythm: 16,
      direction: 'updown',
      pattern: 'groups4',
      octaves: 2,
    })
    expect(parse(tex).tracks[0]!.staves[0]!.bars.length).toBeGreaterThan(2)
  })
})
