/**
 * Chord-chart text, iReal Pro style (issues #519, #522): bars separated by `|`
 * (or new lines), chords separated by spaces, `%` repeats the previous bar,
 * `C/E` is a slash chord. Form marks:
 *
 *   *A, *B, *Intro   section mark on the bar it starts
 *   { ... }          repeat the bars inside (twice, or once per ending)
 *   N1, N2           first and second endings (an ending runs to the `}`)
 *
 *   *A { Cmaj7 | Am7 | N1 Dm7 | G7 } | N2 Dm7 G7 | Cmaj7 | *B Em7 | A7
 *
 * A bar holding only marks hands them to the next chord bar, so a builder can
 * write the marks first. `parseChart` returns the bars as played. Pure.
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
  /** Section mark (`*A`) on the bar that starts the section. */
  section?: string
  /** Ending number when the bar belongs to a first/second ending. */
  ending?: number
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

const SECTION = /^\*(\w{1,12})$/
const ENDING = /^N([1-4])$/
const REPEAT_BAR = (t: string) => t === '%' || t === 'x'

/** A bar as written, before repeats are played out. */
interface Written extends ChartBar {
  open: boolean
  close: boolean
}

export function parseChart(text: string): ParsedChart {
  const written: Written[] = []
  const errors: string[] = []
  const cleaned = text.replace(/[[\]:]/g, ' ').replace(/([{}])/g, ' $1 ')
  const rawBars = cleaned
    .split(/[|\n]/)
    .map((b) => b.trim())
    .filter(Boolean)
  // Marks seen in a bar with no chords wait for the next chord bar.
  let pending: { section?: string; ending?: number; open: boolean } = { open: false }
  let inRepeat = false
  let repeatEnding: number | undefined
  for (const [i, raw] of rawBars.entries()) {
    const tokens = raw.split(/\s+/)
    let close = false
    const chords: ChartChord[] = []
    let copied = false
    for (const t of tokens) {
      const sec = SECTION.exec(t)
      const end = ENDING.exec(t)
      if (sec) pending.section = sec[1]!
      else if (end) pending.ending = Number(end[1])
      else if (t === '{') pending.open = true
      else if (t === '}') close = true
      else if (REPEAT_BAR(t)) {
        const prev = written.at(-1)
        if (prev) {
          chords.push(...prev.chords)
          copied = true
        } else errors.push(`Bar ${i + 1}: nothing to repeat yet`)
      } else {
        const c = parseChord(t)
        if (typeof c === 'string') errors.push(`Bar ${i + 1}: ${c}`)
        else chords.push(c)
      }
    }
    if (chords.length > 4) {
      errors.push(`Bar ${i + 1}: at most 4 chords per bar (extra ignored)`)
      chords.length = 4
    }
    if (!chords.length) {
      // `}` on its own closes the bar before it.
      if (close) {
        const prev = written.at(-1)
        if (prev) prev.close = true
        else errors.push(`Bar ${i + 1}: a repeat cannot end before any chord`)
        if (prev) inRepeat = false
      }
      if (!copied) continue
    }
    if (pending.open) {
      inRepeat = true
      repeatEnding = undefined
    }
    if (pending.ending !== undefined && inRepeat) repeatEnding = pending.ending
    const bar: Written = { chords, open: pending.open, close }
    if (pending.section) bar.section = pending.section
    const ending = pending.ending ?? (inRepeat ? repeatEnding : undefined)
    if (ending !== undefined) bar.ending = ending
    written.push(bar)
    if (close) inRepeat = false
    pending = { open: false }
  }
  return { bars: playOut(written, errors), errors }
}

/** The written bars in playing order: repeats taken, each ending on its pass. */
function playOut(written: readonly Written[], errors: string[]): ChartBar[] {
  // Repeat ranges, [start, end] inclusive. A `}` with no `{` repeats from the
  // start of the chart (or from after the previous repeat).
  const ranges = new Map<number, number>()
  let openAt: number | null = null
  let from = 0
  written.forEach((w, i) => {
    if (w.open) {
      if (openAt !== null) errors.push(`Bar ${i + 1}: repeats inside repeats are not supported`)
      else openAt = i
    }
    if (w.close) {
      ranges.set(openAt ?? from, i)
      openAt = null
      from = i + 1
    }
  })
  if (openAt !== null) errors.push('A repeat starts with { but never ends with }')

  const bars: ChartBar[] = []
  const push = (w: Written) => {
    const bar: ChartBar = { chords: w.chords }
    if (w.section) bar.section = w.section
    if (w.ending !== undefined) bar.ending = w.ending
    bars.push(bar)
  }
  for (let i = 0; i < written.length;) {
    const end = ranges.get(i)
    if (end === undefined) {
      push(written[i]!)
      i++
      continue
    }
    const body = written.slice(i, end + 1)
    const lastEnding = Math.max(0, ...body.map((w) => w.ending ?? 0))
    const passes = Math.max(2, lastEnding + 1)
    for (let p = 1; p <= passes; p++)
      for (const w of body) if (w.ending === undefined || w.ending === p) push(w)
    i = end + 1
  }
  if (bars.length > MAX_CHART_BARS) {
    errors.push(`Only the first ${MAX_CHART_BARS} bars are used`)
    bars.length = MAX_CHART_BARS
  }
  return bars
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

// ── Building a chart by clicking (issue #522) ──────────────────────────

/** Tokens of the last bar (after the last `|` or line break). */
const lastBar = (text: string) =>
  (text.split(/[|\n]/).at(-1) ?? '')
    .replace(/([{}])/g, ' $1 ')
    .split(/\s+/)
    .filter(Boolean)

const isChordToken = (t: string) => REPEAT_BAR(t) || typeof parseChord(t) !== 'string'

/** Bars on the last line, to break lines every four bars. */
const barsOnLastLine = (text: string) =>
  (text.split('\n').at(-1) ?? '').split('|').filter((b) => b.trim()).length

/** Start a new bar holding `token`, unless the last bar only holds marks so far. */
function startBar(text: string, token: string): string {
  const t = text.trimEnd()
  if (!t) return token
  if (!lastBar(t).some(isChordToken)) return `${t} ${token}`
  return `${t}${barsOnLastLine(t) >= 4 ? '\n' : ' | '}${token}`
}

/**
 * The chart with a chord added: in a new bar, or into the last bar when
 * `sameBar` (up to the four-chord limit).
 */
export function addChord(text: string, symbol: string, sameBar = false): string {
  const name = ascii(symbol)
  const t = text.trimEnd()
  const chords = lastBar(t).filter(isChordToken).length
  if (sameBar && chords > 0 && chords < 4 && !/}\s*$/.test(t)) return `${t} ${name}`
  return startBar(t, name)
}

export type ChartMark = 'section' | 'repeat-start' | 'repeat-end' | 'ending-1' | 'ending-2'

/** The first section letter not used yet: A, then B... */
export function nextSection(text: string): string {
  const used = new Set([...text.matchAll(/\*(\w+)/g)].map((m) => m[1]))
  return 'ABCDEFGH'.split('').find((l) => !used.has(l)) ?? 'A'
}

/** The chart with a form mark added where the next chord will go. */
export function addMark(text: string, mark: ChartMark): string {
  const t = text.trimEnd()
  switch (mark) {
    case 'section':
      return startBar(t, `*${nextSection(t)}`)
    case 'repeat-start':
      return startBar(t, '{')
    case 'ending-1':
      return startBar(t, 'N1')
    case 'ending-2':
      // The second ending follows the end of the repeat.
      return startBar(/}\s*$/.test(t) || !t ? t : `${t} }`, 'N2')
    case 'repeat-end':
      return t ? `${t} }` : t
  }
}

/** The chart without its last token (a chord or a mark) and dangling bar lines. */
export function removeLast(text: string): string {
  return text
    .trimEnd()
    .replace(/[^\s|]+$/, '')
    .replace(/[\s|]+$/, '')
}
