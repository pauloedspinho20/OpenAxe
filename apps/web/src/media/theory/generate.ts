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
  artist?: string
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
    ...(h.artist ? [`\\artist "${esc(h.artist)}"`] : []),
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
/** Practice sequence over the scale: straight, in 3rds, or groups of 3 or 4 notes. */
export type Pattern = 'straight' | 'thirds' | 'groups3' | 'groups4'

export const PATTERNS: readonly { id: Pattern; label: string }[] = [
  { id: 'straight', label: 'Straight' },
  { id: 'thirds', label: 'In 3rds' },
  { id: 'groups3', label: 'Groups of 3' },
  { id: 'groups4', label: 'Groups of 4' },
]

function sequence<T>(run: readonly T[], pattern: Pattern): T[] {
  if (pattern === 'straight' || run.length < 3) return [...run]
  const out: T[] = []
  if (pattern === 'thirds') {
    for (let i = 0; i + 2 < run.length; i++) out.push(run[i]!, run[i + 2]!)
    out.push(run.at(-1)!)
    return out
  }
  const size = pattern === 'groups3' ? 3 : 4
  for (let i = 0; i + size <= run.length; i++) out.push(...run.slice(i, i + size))
  return out
}

/** The note order a scale exercise plays: `up` is the run from low to high. */
export function practiceOrder<T>(
  up: readonly T[],
  direction: Direction,
  pattern: Pattern = 'straight',
): T[] {
  const down = [...up].reverse()
  if (direction === 'up') return sequence(up, pattern)
  if (direction === 'down') return sequence(down, pattern)
  const rise = sequence(up, pattern)
  const fall = sequence(down, pattern)
  return [...rise, ...(fall[0] === rise.at(-1) ? fall.slice(1) : fall)]
}

export interface ScaleExercise extends TexHeader {
  /** Boxes to play, in order (one box = one position). */
  boxes: readonly (readonly NeckNote[])[]
  /** Optional section label for each box; when set, each box starts on a new bar. */
  boxLabels?: readonly string[]
  rhythm: Rhythm
  direction: Direction
  pattern?: Pattern
}

const byPitch = (open: number[]) => (a: NeckNote, b: NeckNote) =>
  open[a.string]! + a.fret - (open[b.string]! + b.fret)

/** A scale run up and/or down through each box, packed into 4/4 bars. */
export function scaleExerciseTex(o: ScaleExercise): string {
  const open = openPitches(o.tunings)
  const strings = o.tunings.length
  const perBar = o.rhythm
  const cell = (n: NeckNote) => `${n.fret}.${texString(n.string, strings)}`
  const packBars = (notes: readonly string[], section?: string, setDuration = false): string[] => {
    const out: string[] = []
    for (let i = 0; i < notes.length; i += perBar) {
      const chunk = notes.slice(i, i + perBar)
      while (chunk.length < perBar) chunk.push('r')
      const prefix: string[] = []
      if (i === 0 && section) prefix.push(`\\section "${esc(section)}"`)
      if (i === 0 && setDuration) prefix.push(`:${o.rhythm}`)
      out.push([...prefix, ...chunk].join(' '))
    }
    return out
  }
  const bars: string[] = []
  if (o.boxLabels && o.boxLabels.length > 0) {
    o.boxes.forEach((box, idx) => {
      const up = [...box].sort(byPitch(open))
      const notes = practiceOrder(up, o.direction, o.pattern).map(cell)
      bars.push(...packBars(notes, o.boxLabels?.[idx], idx === 0))
    })
  } else {
    const seq: string[] = []
    for (const box of o.boxes) {
      const up = [...box].sort(byPitch(open))
      seq.push(...practiceOrder(up, o.direction, o.pattern).map(cell))
    }
    bars.push(...packBars(seq, undefined, true))
  }
  return [...header(o), bars.join(' |\n') || `:${o.rhythm} r`].join('\n')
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
  pattern?: Pattern
  /** 1 or 2 octaves. */
  octaves?: number
}

/** A scale run on a keyboard staff, packed into 4/4 bars. */
export function pianoScaleTex(o: PianoScale): string {
  const r = rootMidi(o.rootPc)
  const octaves = Math.max(1, Math.min(2, Math.round(o.octaves ?? 1)))
  const up: number[] = []
  for (let k = 0; k < octaves; k++) up.push(r + 12 * k, ...o.semitones.map((x) => r + 12 * k + x))
  up.push(r + 12 * octaves)
  const cells = practiceOrder(up, o.direction, o.pattern).map(texPitch)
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
