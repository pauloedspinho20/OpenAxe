/**
 * Chord-chart text, iReal Pro style (issue #519): bars separated by `|` (or
 * new lines), chords separated by spaces, `%` repeats the previous bar,
 * `C/E` is a slash chord. Pure.
 *
 *   Am7 | D7 | Gmaj7 | Cmaj7 | F#m7b5 B7 | Em7 | Am7 D7 | Gmaj7
 */
import { QUALITIES } from '../tabs/chords'
import { parseRoot, pc, ROOT_NAMES } from './pitch'

export interface ChartChord {
  /** As written, e.g. "Am7/G". */
  symbol: string
  /** Root pitch class (0 = C). */
  root: number
  /** Quality id from `QUALITIES`. */
  quality: string
  intervals: readonly number[]
  /** Bass pitch class for a slash chord, else null. */
  bass: number | null
}

export interface ChartBar {
  chords: ChartChord[]
}

export interface ParsedChart {
  bars: ChartBar[]
  errors: string[]
}

export const MAX_CHART_BARS = 128

/** Written suffix -> quality id (ASCII flats and sharps). */
const SUFFIX: Record<string, string> = {
  '': '',
  maj: '',
  M: '',
  major: '',
  m: 'm',
  min: 'm',
  '-': 'm',
  minor: 'm',
  '7': '7',
  dom7: '7',
  m7: 'm7',
  min7: 'm7',
  '-7': 'm7',
  maj7: 'maj7',
  M7: 'maj7',
  Δ: 'maj7',
  Δ7: 'maj7',
  '6': '6',
  m6: 'm6',
  '-6': 'm6',
  '9': '9',
  m9: 'm9',
  '-9': 'm9',
  maj9: 'maj9',
  M9: 'maj9',
  add9: 'add9',
  sus4: 'sus4',
  sus: 'sus4',
  sus2: 'sus2',
  '7sus4': '7sus4',
  '7sus': '7sus4',
  '5': '5',
  dim: 'dim',
  o: 'dim',
  dim7: 'dim7',
  o7: 'dim7',
  m7b5: 'm7♭5',
  ø: 'm7♭5',
  ø7: 'm7♭5',
  aug: 'aug',
  '+': 'aug',
  '7#9': '7♯9',
  '13': '13',
  '69': '6/9',
  '6/9': '6/9',
  mMaj7: 'mMaj7',
  'm(maj7)': 'mMaj7',
  mM7: 'mMaj7',
  '-maj7': 'mMaj7',
  '7b9': '7♭9',
  '7#5': '7♯5',
  '7+': '7♯5',
  '+7': '7♯5',
  aug7: '7♯5',
  '7b5': '7♭5',
  'maj7#11': 'maj7♯11',
  'M7#11': 'maj7♯11',
  m11: 'm11',
  '-11': 'm11',
}

/** Splits a bar's chord count into beat lengths that sum to 4 (each 1, 2 or 4). */
export function chordBeats(count: number): number[] {
  if (count <= 1) return [4]
  if (count === 2) return [2, 2]
  if (count === 3) return [1, 1, 2]
  return [1, 1, 1, 1]
}

const TOKEN = /^([A-G][#b♯♭]?)(.*?)(?:\/([A-G][#b♯♭]?))?$/

/** One chord symbol, or an error message. */
export function parseChord(symbol: string): ChartChord | string {
  const m = TOKEN.exec(symbol)
  if (!m) return `"${symbol}" is not a chord`
  const root = parseRoot(m[1]!)
  const quality = SUFFIX[m[2]!.replace(/♭/g, 'b').replace(/♯/g, '#')]
  const q = quality === undefined ? undefined : QUALITIES.find((x) => x.id === quality)
  if (!root || !q) return `Unknown chord type in "${symbol}"`
  const bass = m[3] ? (parseRoot(m[3])?.pc ?? null) : null
  return { symbol, root: root.pc, quality: q.id, intervals: q.intervals, bass }
}

export function parseChart(text: string): ParsedChart {
  const bars: ChartBar[] = []
  const errors: string[] = []
  const cleaned = text.replace(/[[\]{}:]/g, ' ')
  const rawBars = cleaned
    .split(/[|\n]/)
    .map((b) => b.trim())
    .filter(Boolean)
  for (const [i, raw] of rawBars.entries()) {
    if (bars.length >= MAX_CHART_BARS) {
      errors.push(`Only the first ${MAX_CHART_BARS} bars are used`)
      break
    }
    const tokens = raw.split(/\s+/)
    if (tokens.length === 1 && (tokens[0] === '%' || tokens[0] === 'x')) {
      const prev = bars.at(-1)
      if (prev) bars.push({ chords: prev.chords })
      else errors.push(`Bar ${i + 1}: nothing to repeat yet`)
      continue
    }
    const chords: ChartChord[] = []
    for (const t of tokens) {
      const c = parseChord(t)
      if (typeof c === 'string') errors.push(`Bar ${i + 1}: ${c}`)
      else chords.push(c)
    }
    if (chords.length > 4) {
      errors.push(`Bar ${i + 1}: at most 4 chords per bar (extra ignored)`)
      chords.length = 4
    }
    if (chords.length) bars.push({ chords })
  }
  return { bars, errors }
}

/** Chart text from chord names, one per bar, e.g. a progression in a key. */
export function chartText(names: readonly string[]): string {
  return names.join(' | ')
}

export const CHART_ROOTS = ROOT_NAMES

const ascii = (s: string) => s.replace(/♭/g, 'b').replace(/♯/g, '#')

/**
 * The chart moved by `semitones`, keeping its layout (bar lines, repeats,
 * line breaks). Roots and slash basses take the usual key spellings (B♭, not A♯).
 */
export function transposeChart(text: string, semitones: number): string {
  const move = (name: string) => {
    const r = parseRoot(name)
    return r ? ascii(ROOT_NAMES[pc(r.pc + semitones)]!) : name
  }
  return text
    .split(/([\s|[\]{}:]+)/)
    .map((tok) => {
      const m = TOKEN.exec(tok)
      if (!tok || !m || typeof parseChord(tok) === 'string') return tok
      return `${move(m[1]!)}${m[2]}${m[3] ? `/${move(m[3])}` : ''}`
    })
    .join('')
}

/** Rough length of the arrangement in seconds (4/4). */
export const chartSeconds = (bars: number, choruses: number, tempo: number) =>
  Math.round((bars * Math.max(1, choruses) * 4 * 60) / Math.max(1, tempo))
