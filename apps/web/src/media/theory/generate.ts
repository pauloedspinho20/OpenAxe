/**
 * AlphaTex generators for the THEORY view (issue #519): a scale exercise, a
 * chord sheet and a progression, written in the same header style as
 * `newSongTex` so the normal import path and the tabs engine take them from
 * there. Pure.
 */
import { model } from '@coderline/alphatab'

import { QUALITIES, ROOTS, voicings, type Voicing } from '../tabs/chords'
import { openPitches } from '../tabs/fretboard'
import { texPitch } from './backing'
import type { NeckNote } from './neck'

const esc = (s: string) => s.replace(/\\/g, '\\\\').replace(/"/g, '\\"')
const ascii = (s: string) => s.replace(/♯/g, '#').replace(/♭/g, 'b')

export interface TexHeader {
  title: string
  tempo: number
  /** alphaTab's list: highest string first. */
  tunings: readonly number[]
  capo: number
  /** GM program (25 = steel guitar, 29 = overdriven, 33 = bass). */
  program: number
}

function header(h: TexHeader): string[] {
  const names = h.tunings.map((p) => model.Tuning.getTextForTuning(p, true))
  return [
    `\\title "${esc(h.title)}"`,
    `\\tempo ${Math.round(Math.min(400, Math.max(20, h.tempo)))}`,
    `\\track "${esc(h.title)}" { instrument ${h.program} }`,
    '\\staff {score tabs}',
    `\\tuning (${names.join(' ')})`,
    ...(h.capo > 0 ? [`\\capo ${h.capo}`] : []),
    '\\ts (4 4)',
  ]
}

/** AlphaTex string number: 1 = highest, the reverse of the model's. */
const texString = (modelString: number, strings: number) => strings - modelString + 1

export type Rhythm = 4 | 8 | 16
export type Direction = 'up' | 'down' | 'updown'

export interface ScaleExercise extends TexHeader {
  /** Boxes to play, in order (one box = one position). */
  boxes: readonly (readonly NeckNote[])[]
  rhythm: Rhythm
  direction: Direction
}

const byPitch = (open: number[]) => (a: NeckNote, b: NeckNote) =>
  open[a.string]! + a.fret - (open[b.string]! + b.fret)

/** A scale run up and/or down through each box, packed into 4/4 bars. */
export function scaleExerciseTex(o: ScaleExercise): string {
  const open = openPitches(o.tunings)
  const strings = o.tunings.length
  const perBar = o.rhythm
  const cell = (n: NeckNote) => `${n.fret}.${texString(n.string, strings)}`
  const seq: string[] = []
  for (const box of o.boxes) {
    const up = [...box].sort(byPitch(open))
    const down = [...up].reverse()
    if (o.direction === 'up') seq.push(...up.map(cell))
    else if (o.direction === 'down') seq.push(...down.map(cell))
    else seq.push(...up.map(cell), ...down.slice(1).map(cell))
  }
  const bars: string[] = []
  for (let i = 0; i < seq.length; i += perBar) {
    const chunk = seq.slice(i, i + perBar)
    while (chunk.length < perBar) chunk.push('r')
    bars.push(chunk.join(' '))
  }
  return [...header(o), `:${o.rhythm}`, bars.join(' |\n') || 'r'].join('\n')
}

export type Strum = 'strum' | 'arpeggio' | 'whole'

export interface ChordSpec {
  /** Root pitch class (0 = C) as in `ROOTS`. */
  root: number
  /** Quality id from `QUALITIES`. */
  quality: string
  /** Name shown over the bar. */
  name?: string
  /** Chosen voicing; otherwise the first one the library offers. */
  voicing?: Voicing
}

export interface ChordSheet extends TexHeader {
  chords: readonly ChordSpec[]
  style: Strum
}

export function chordName(c: ChordSpec): string {
  return c.name ?? `${ROOTS[c.root]}${c.quality}`
}

/** Voicing for a chord at the sheet's tuning and capo (frets as written). */
export function pickVoicing(c: ChordSpec, tunings: readonly number[], capo: number) {
  if (c.voicing) return c.voicing
  return voicings(tunings, (((c.root - capo) % 12) + 12) % 12, c.quality)[0] ?? null
}

/** One chord per bar: strummed quarters, arpeggiated eighths, or one whole-note chord. */
export function chordSheetTex(o: ChordSheet): string {
  const strings = o.tunings.length
  const bars = o.chords.map((c) => {
    const v = pickVoicing(c, o.tunings, o.capo)
    if (!v) return 'r.1'
    const played = v.frets
      .map((f, i) => (f < 0 ? null : `${f}.${texString(i + 1, strings)}`))
      .filter((x): x is string => x !== null)
    const label = `{ch "${esc(ascii(chordName(c)))}"}`
    const chord = `(${played.join(' ')})`
    if (o.style === 'whole') return `:1 ${chord} ${label}`
    if (o.style === 'strum') return `:4 ${chord} ${label} ${chord} ${chord} ${chord}`
    const arp = [...played, ...played.slice(1, -1).reverse()]
    const eighths = Array.from({ length: 8 }, (_, i) => arp[i % arp.length]!)
    return `:8 ${eighths[0]} ${label} ${eighths.slice(1).join(' ')}`
  })
  return [...header(o), bars.join(' |\n') || 'r.1'].join('\n')
}

/** Quality ids, for pickers. */
export const CHORD_QUALITIES = QUALITIES

/** MIDI note for the root, kept near middle C. */
const rootMidi = (rootPc: number) => 60 + (rootPc > 6 ? rootPc - 12 : rootPc)

function pianoHeader(title: string, tempo: number, program: number): string[] {
  return [
    `\\title "${esc(title)}"`,
    `\\tempo ${Math.round(Math.min(400, Math.max(20, tempo)))}`,
    `\\track "${esc(title)}" { instrument ${program} }`,
    '\\staff {score}',
    '\\ts (4 4)',
  ]
}

export interface PianoScale {
  title: string
  tempo: number
  program: number
  rootPc: number
  /** Scale pitch classes above the root, in order (semitones 1..11). */
  semitones: readonly number[]
  rhythm: Rhythm
  direction: Direction
}

/** A one-octave scale run on a keyboard staff, packed into 4/4 bars. */
export function pianoScaleTex(o: PianoScale): string {
  const r = rootMidi(o.rootPc)
  const up = [r, ...o.semitones.map((x) => r + x), r + 12]
  const down = [...up].reverse()
  const seq = o.direction === 'up' ? up : o.direction === 'down' ? down : [...up, ...down.slice(1)]
  const cells = seq.map(texPitch)
  const bars: string[] = []
  for (let i = 0; i < cells.length; i += o.rhythm) {
    const chunk = cells.slice(i, i + o.rhythm)
    while (chunk.length < o.rhythm) chunk.push('r')
    bars.push(chunk.join(' '))
  }
  return [...pianoHeader(o.title, o.tempo, o.program), `:${o.rhythm}`, bars.join(' |\n')].join('\n')
}

export interface PianoChord {
  rootPc: number
  intervals: readonly number[]
  name: string
}

/** Chords on a keyboard staff: four per bar when strummed, spread when arpeggiated, or whole notes. */
export function pianoChordTex(o: {
  title: string
  tempo: number
  program: number
  chords: readonly PianoChord[]
  style: Strum
}): string {
  const bars = o.chords.map((c) => {
    const r = rootMidi(c.rootPc)
    const notes = c.intervals.map((i) => texPitch(r + i))
    const label = ` {ch "${esc(ascii(c.name))}"}`
    if (o.style === 'whole') return `:1 (${notes.join(' ')})${label}`
    if (o.style === 'arpeggio') {
      const run = [...notes, ...notes.slice(1, -1).reverse()]
      const cells = Array.from({ length: 8 }, (_, i) => run[i % run.length]!)
      return `:8 ${cells.join(' ')}`.replace(/^(:8 \S+)/, `$1${label}`)
    }
    return `:4 ${Array.from({ length: 4 }, (_, i) => `(${notes.join(' ')})${i === 0 ? label : ''}`).join(' ')}`
  })
  return [...pianoHeader(o.title, o.tempo, o.program), bars.join(' |\n')].join('\n')
}
