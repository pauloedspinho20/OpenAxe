/**
 * Backing-track generator, iReal Pro style (issue #519): a parsed chord chart
 * plus a style becomes a multi-track AlphaTex song (drums, bass, chords). The
 * tabs engine renders it with alphaTab's MIDI synthesizer and soundfont into
 * the shared transport, so speed, transpose, loop, count-in and per-track mute
 * all work as for any song. Pure.
 */
import { model } from '@coderline/alphatab'

import { openPitches, placePitch } from '../tabs/fretboard'
import { chordBeats, transposeChart, type ChartBar, type ChartChord } from './chart'

export type StyleId =
  'rock' | 'ballad' | 'blues' | 'swing' | 'bossa' | 'funk' | 'reggae' | 'metal' | 'waltz' | 'six8'

export interface StyleDef {
  id: StyleId
  label: string
  /** Default tempo, bpm (quarter notes). */
  tempo: number
  hint: string
  /** Time signature; 4/4 when absent. */
  meter?: readonly [number, number]
  /** The chords instrument that suits it, picked when the style is chosen. */
  comp?: CompInstrument
}

export const STYLES: readonly StyleDef[] = [
  {
    id: 'rock',
    label: 'Rock (straight 8ths)',
    tempo: 120,
    hint: 'Kick and snare, 8th-note hats and bass',
  },
  { id: 'ballad', label: 'Ballad', tempo: 68, hint: 'Half-time feel, sustained chords' },
  {
    id: 'blues',
    label: 'Blues shuffle',
    tempo: 100,
    hint: 'Triplet shuffle, walking 1-3-5-6 bass',
  },
  {
    id: 'swing',
    label: 'Jazz swing',
    tempo: 140,
    hint: 'Ride pattern, walking bass, Charleston comping',
  },
  {
    id: 'bossa',
    label: 'Bossa nova',
    tempo: 130,
    hint: 'Rim-shot clave, root-fifth bass, syncopated chords',
  },
  {
    id: 'funk',
    label: 'Funk (16ths)',
    tempo: 100,
    hint: '16th-note hats, syncopated kick and bass, short chord stabs',
    comp: 'guitar',
  },
  {
    id: 'reggae',
    label: 'Reggae one drop',
    tempo: 76,
    hint: 'Kick and rim on beat 3, off-beat skank chords',
    comp: 'organ',
  },
  {
    id: 'metal',
    label: 'Metal',
    tempo: 160,
    hint: 'Driving kick, 8th-note bass and power chords',
    comp: 'drive',
  },
  {
    id: 'waltz',
    label: 'Jazz waltz (3/4)',
    tempo: 150,
    hint: 'Three to the bar: bass on 1, chords on 2 and 3',
    meter: [3, 4],
  },
  {
    id: 'six8',
    label: '6/8 ballad',
    tempo: 120,
    hint: 'Two dotted-quarter beats to the bar, rolling 8ths',
    meter: [6, 8],
  },
]

/** A style's time signature. */
export const meterOf = (style: StyleId): readonly [number, number] =>
  STYLES.find((x) => x.id === style)?.meter ?? [4, 4]

/** Quarter notes in one bar of a style (6/8 = 3). */
export const barQuarters = (style: StyleId) => {
  const [num, den] = meterOf(style)
  return (num * 4) / den
}

/** How a bar of `count` chords splits, in quarter notes, for a style. */
export function barLengths(count: number, style: StyleId): number[] {
  const [num, den] = meterOf(style)
  if (num === 4 && den === 4) return chordBeats(count)
  if (den === 8) return count <= 1 ? [3] : [1.5, 1.5]
  return count <= 1 ? [3] : count === 2 ? [2, 1] : [1, 1, 1]
}

export type CompInstrument = 'piano' | 'epiano' | 'guitar' | 'organ' | 'drive'

export const COMP_INSTRUMENTS: readonly { id: CompInstrument; label: string; program: number }[] = [
  { id: 'piano', label: 'Piano', program: 0 },
  { id: 'epiano', label: 'Electric piano', program: 4 },
  { id: 'guitar', label: 'Clean guitar', program: 27 },
  { id: 'organ', label: 'Organ', program: 16 },
  { id: 'drive', label: 'Distorted guitar', program: 30 },
]

/** One event: `q` quarter notes long (1/3 = an eighth-note triplet), notes null = rest. */
interface Ev {
  q: number
  tu?: boolean
  notes: number[] | null
}

const KICK = 36
const RIM = 37
const SNARE = 38
const HAT = 42
const PEDAL = 44
const RIDE = 51
const STICK = 37

const T3 = 1 / 3

// ── Drums (one bar of 4/4) ─────────────────────────────────────────────

const straight8 = (hits: (number[] | null)[]): Ev[] => hits.map((notes) => ({ q: 0.5, notes }))
const straight16 = (hits: (number[] | null)[]): Ev[] => hits.map((notes) => ({ q: 0.25, notes }))
const quarters = (hits: (number[] | null)[]): Ev[] => hits.map((notes) => ({ q: 1, notes }))
const triplet8 = (hits: (number[] | null)[]): Ev[] =>
  hits.map((notes) => ({ q: T3, tu: true, notes }))

function drumBar(style: StyleId): Ev[] {
  switch (style) {
    case 'rock':
      return straight8([
        [KICK, HAT],
        [HAT],
        [SNARE, HAT],
        [HAT],
        [KICK, HAT],
        [KICK, HAT],
        [SNARE, HAT],
        [HAT],
      ])
    case 'ballad':
      return straight8([
        [KICK, RIDE],
        [RIDE],
        [RIDE],
        [RIDE],
        [SNARE, RIDE],
        [RIDE],
        [RIDE],
        [RIDE],
      ])
    case 'blues': {
      const beat = (low: number[] | null): (number[] | null)[] => [
        low ? [...low, HAT] : [HAT],
        null,
        [HAT],
      ]
      return triplet8([...beat([KICK]), ...beat([SNARE]), ...beat([KICK]), ...beat([SNARE])])
    }
    case 'swing': {
      const ride = (skip: boolean, foot: boolean): (number[] | null)[] => [
        foot ? [RIDE, PEDAL] : [RIDE],
        null,
        skip ? [RIDE] : null,
      ]
      return triplet8([
        ...ride(false, false),
        ...ride(true, true),
        ...ride(false, false),
        ...ride(true, true),
      ])
    }
    case 'bossa':
      return straight8([
        [KICK, HAT, RIM],
        [HAT],
        [HAT],
        [KICK, HAT, RIM],
        [KICK, HAT],
        [HAT],
        [HAT, RIM],
        [KICK, HAT],
      ])
    case 'funk':
      return straight16([
        [KICK, HAT],
        [HAT],
        [HAT],
        [KICK, HAT],
        [SNARE, HAT],
        [HAT],
        [HAT],
        [HAT],
        [HAT],
        [HAT],
        [KICK, HAT],
        [HAT],
        [SNARE, HAT],
        [HAT],
        [KICK, HAT],
        [HAT],
      ])
    case 'reggae':
      // One drop: nothing on 1, kick and rim together on 3.
      return straight8([[HAT], [HAT], [HAT], [HAT], [KICK, RIM, HAT], [HAT], [HAT], [HAT]])
    case 'metal':
      return straight8([
        [KICK, HAT],
        [KICK, HAT],
        [KICK, SNARE, HAT],
        [KICK, HAT],
        [KICK, HAT],
        [KICK, HAT],
        [KICK, SNARE, HAT],
        [KICK, HAT],
      ])
    case 'waltz':
      return quarters([
        [KICK, RIDE],
        [RIDE, PEDAL],
        [RIDE, PEDAL],
      ])
    case 'six8':
      return straight8([[KICK, HAT], [HAT], [HAT], [SNARE, HAT], [HAT], [HAT]])
  }
}

/** A count-in bar: sticks on each beat (each dotted quarter in 6/8). */
function countInBar(style: StyleId): Ev[] {
  const [num, den] = meterOf(style)
  return den === 8
    ? Array.from({ length: num / 3 }, () => ({ q: 1.5, notes: [STICK] }))
    : Array.from({ length: num }, () => ({ q: 1, notes: [STICK] }))
}

// ── Bass ────────────────────────────────────────────────────────────────

type Tone = 'R' | '3' | '5' | '6' | '7' | 'A'
interface BassStep {
  q: number
  tone: Tone | null
}

const step = (q: number, tone: Tone | null): BassStep => ({ q, tone })

function bassPattern(style: StyleId): BassStep[] {
  switch (style) {
    case 'rock':
      return Array.from({ length: 8 }, () => step(0.5, 'R'))
    case 'ballad':
      return [step(2, 'R'), step(2, '5')]
    case 'blues':
      return [step(1, 'R'), step(1, '3'), step(1, '5'), step(1, '6')]
    case 'swing':
      return [step(1, 'R'), step(1, '3'), step(1, '5'), step(1, 'A')]
    case 'bossa':
      return [step(1.5, 'R'), step(0.5, '5'), step(1.5, 'R'), step(0.5, '5')]
    case 'funk':
      return [
        step(0.5, 'R'),
        step(0.25, null),
        step(0.25, 'R'),
        step(0.5, '7'),
        step(0.5, 'R'),
        step(0.25, null),
        step(0.25, '5'),
        step(0.5, 'R'),
        step(1, null),
      ]
    case 'reggae':
      return [step(0.5, null), step(1, 'R'), step(0.5, 'R'), step(1, '5'), step(1, null)]
    case 'metal':
      return Array.from({ length: 8 }, () => step(0.5, 'R'))
    case 'waltz':
      return [step(1, 'R'), step(1, '5'), step(1, '3')]
    case 'six8':
      return [step(1.5, 'R'), step(1.5, '5')]
  }
}

/** Cut a pattern to `len` quarter notes, padding with rest if it is short. */
function clip<T extends { q: number }>(pattern: T[], len: number, rest: (q: number) => T): T[] {
  const out: T[] = []
  let at = 0
  for (const p of pattern) {
    if (at >= len - 1e-9) break
    const q = Math.min(p.q, len - at)
    out.push({ ...p, q })
    at += q
  }
  if (at < len - 1e-9) out.push(rest(len - at))
  return out
}

const BASS_LOW = 28 // E1
const BASS_HIGH = 45 // A2

const pcOf = (n: number) => ((n % 12) + 12) % 12

function semisFor(tone: Tone, intervals: readonly number[]): number {
  const has = (n: number) => intervals.includes(n)
  switch (tone) {
    case 'R':
      return 0
    case '3':
      return has(3) ? 3 : has(4) ? 4 : has(5) ? 5 : 7
    case '5':
      return has(6) ? 6 : has(8) ? 8 : 7
    case '6':
      return has(3) ? 10 : 9
    case '7':
      return has(11) ? 11 : 10
    case 'A':
      return 0
  }
}

/** The octave of `pc` nearest to `near`, kept inside the bass range. */
function nearestBass(pc: number, near: number): number {
  let best = BASS_LOW + pcOf(pc - BASS_LOW)
  for (let p = BASS_LOW; p <= BASS_HIGH; p++)
    if (pcOf(p) === pc && Math.abs(p - near) < Math.abs(best - near)) best = p
  return best
}

// ── Comping ─────────────────────────────────────────────────────────────

const hit = (q: number): [number, boolean] => [q, true]
const gap = (q: number): [number, boolean] => [q, false]

function compPattern(style: StyleId): [number, boolean][] {
  switch (style) {
    case 'rock':
      return [hit(1), hit(1), hit(1), hit(1)]
    case 'ballad':
      return [hit(4)]
    case 'blues':
      return [gap(1), hit(1), gap(1), hit(1)]
    case 'swing':
      return [hit(1), gap(0.5), hit(0.5), gap(2)]
    case 'bossa':
      return [hit(1), gap(0.5), hit(0.5), gap(1), hit(0.5), gap(0.5)]
    case 'funk':
      return [
        gap(0.5),
        hit(0.25),
        gap(0.75),
        hit(0.25),
        gap(0.75),
        hit(0.25),
        gap(0.25),
        hit(0.5),
        gap(0.5),
      ]
    case 'reggae':
      // The skank: short chords on 2 and 4's off-beats.
      return [gap(1), hit(0.5), gap(1.5), hit(0.5), gap(0.5)]
    case 'metal':
      return Array.from({ length: 8 }, () => hit(0.5))
    case 'waltz':
      return [gap(1), hit(1), hit(1)]
    case 'six8':
      return [hit(1.5), hit(1.5)]
  }
}

/** Root, fifth and octave low in the range: the power chord metal plays. */
export function powerChord(root: number): number[] {
  const r = 40 + pcOf(root - 40)
  return [r, r + 7, r + 12]
}

/** Close-position voicing of a chord, near the previous one (simple voice leading). */
export function compVoicing(
  prev: readonly number[] | null,
  root: number,
  intervals: readonly number[],
): number[] {
  let tones = [...new Set(intervals.map((i) => pcOf(root + i)))]
  if (tones.length >= 5) tones = tones.filter((t) => t !== pcOf(root + 7))
  const target = prev?.length ? prev.reduce((a, b) => a + b, 0) / prev.length : 62
  let best: number[] = []
  let bestCost = Infinity
  for (let r = 0; r < tones.length; r++) {
    const order = [...tones.slice(r), ...tones.slice(0, r)]
    for (const low of [48, 53, 58]) {
      const notes: number[] = []
      let at = low - 1
      for (const t of order) {
        let p = at + 1
        while (pcOf(p) !== t) p++
        notes.push(p)
        at = p
      }
      const mean = notes.reduce((a, b) => a + b, 0) / notes.length
      const cost =
        Math.abs(mean - target) + (notes.at(-1)! > 74 ? 20 : 0) + (notes[0]! < 46 ? 20 : 0)
      if (cost < bestCost) {
        bestCost = cost
        best = notes
      }
    }
  }
  return best
}

// ── AlphaTex output ─────────────────────────────────────────────────────

const esc = (s: string) => s.replace(/\\/g, '\\\\').replace(/"/g, '\\"')
const ascii = (s: string) => s.replace(/♯/g, '#').replace(/♭/g, 'b')

/** Note values: quarter-note length, alphaTex duration, dotted. */
const DUR: [number, number, boolean][] = [
  [4, 1, false],
  [3, 2, true],
  [2, 2, false],
  [1.5, 4, true],
  [1, 4, false],
  [0.75, 8, true],
  [0.5, 8, false],
  [0.25, 16, false],
]

/** Break a length into legal note values (e.g. 1.5 -> 1 + 0.5). */
function pieces(q: number): number[] {
  const out: number[] = []
  let left = q
  for (const [len] of DUR) {
    while (left >= len - 1e-9) {
      out.push(len)
      left -= len
    }
  }
  return out
}

const NAMES = ['c', 'c#', 'd', 'd#', 'e', 'f', 'f#', 'g', 'g#', 'a', 'a#', 'b']
/** alphaTex note name for a MIDI pitch (c4 = 60). */
export const texPitch = (midi: number) => `${NAMES[pcOf(midi)]}${Math.floor(midi / 12) - 1}`

interface Track {
  name: string
  header: string[]
  /** Events per bar. */
  bars: Ev[][]
  /** Written note for a pitch/hit list. */
  note: (notes: number[]) => string
  /** Chord labels by `bar:eventIndex`. */
  labels?: Map<string, string>
}

function emitTrack(
  t: Track,
  sections: Map<number, string>,
  first: boolean,
  tempos: Map<number, number>,
): string {
  const out: string[] = [...t.header]
  const bars = t.bars.map((events, b) => {
    const parts: string[] = []
    if (first && sections.has(b)) parts.push(`\\section "${esc(sections.get(b)!)}"`)
    if (first && tempos.has(b)) parts.push(`\\tempo ${tempos.get(b)}`)
    events.forEach((e, i) => {
      const label = t.labels?.get(`${b}:${i}`)
      const effect = label ? `ch "${esc(ascii(label))}"` : ''
      if (e.tu) {
        const body = e.notes ? t.note(e.notes) : 'r'
        parts.push(`:8 ${body} {tu 3}`)
        return
      }
      const [head, ...rest] = pieces(e.q)
      const dur = (q: number) => DUR.find(([len]) => len === q)!
      const value = (q: number, body: string, label = '') => {
        const [, d, dotted] = dur(q)
        const fx = [dotted ? 'd' : '', label].filter(Boolean).join(' ')
        return `:${d} ${body}${fx ? ` {${fx}}` : ''}`
      }
      parts.push(value(head!, e.notes ? t.note(e.notes) : 'r', effect))
      for (const q of rest) parts.push(value(q, 'r'))
    })
    return parts.join(' ')
  })
  out.push(bars.join(' |\n'))
  return out.join('\n')
}

export interface BackingOptions {
  title: string
  tempo: number
  style: StyleId
  bars: readonly ChartBar[]
  /** How many times the chart is played. */
  choruses: number
  comp: CompInstrument
  /** Bass tuning, highest string first (alphaTab order). */
  bassTunings?: readonly number[]
  /** Semitones the key moves at each new chorus (iReal's "change key every chorus"). */
  keyStep?: number
  /** Bpm added at each new chorus, for working a tune up to speed. */
  tempoStep?: number
  /** One bar of sticks before the first chorus. */
  countIn?: boolean
  /** Track levels, 0 (muted) to 15 (alphaTab's default, full). */
  mix?: Partial<Record<MixTrack, number>>
}

export type MixTrack = 'drums' | 'bass' | 'chords'

/** Levels offered per track. 15 is alphaTab's default volume. */
export const MIX_LEVELS: readonly { value: number; label: string }[] = [
  { value: 15, label: 'Full' },
  { value: 10, label: 'Medium' },
  { value: 6, label: 'Quiet' },
  { value: 0, label: 'Off' },
]

/** Tempo increases per chorus offered. */
export const TEMPO_STEPS: readonly { bpm: number; label: string }[] = [
  { bpm: 0, label: 'Same tempo every chorus' },
  { bpm: 5, label: '+5 bpm each chorus' },
  { bpm: 10, label: '+10 bpm each chorus' },
  { bpm: 20, label: '+20 bpm each chorus' },
]

const clampTempo = (t: number) => Math.round(Math.min(300, Math.max(30, t)))

/** Tempo of chorus `c` (0-based) with a per-chorus step. */
export const chorusTempo = (tempo: number, step: number, c: number) => clampTempo(tempo + step * c)

/** Track header properties: the instrument, and the level when one is set. */
function trackProps(program: number, level: number | undefined): string {
  if (level === undefined) return `instrument ${program}`
  if (level <= 0) return `instrument ${program} mute`
  return `instrument ${program} volume ${Math.round(Math.min(16, level))}`
}

/** Key changes offered per chorus, in semitones. */
export const KEY_STEPS: readonly { semis: number; label: string }[] = [
  { semis: 0, label: 'Same key every chorus' },
  { semis: 1, label: 'Up a half step each chorus' },
  { semis: 2, label: 'Up a whole step each chorus' },
  { semis: 5, label: 'Up a 4th each chorus (cycle of 4ths)' },
  { semis: 7, label: 'Up a 5th each chorus' },
  { semis: -1, label: 'Down a half step each chorus' },
]

/** A chord moved by `semis`, symbol included. */
function shiftChord(c: ChartChord, semis: number): ChartChord {
  if (pcOf(semis) === 0) return c
  return {
    ...c,
    root: pcOf(c.root + semis),
    bass: c.bass === null ? null : pcOf(c.bass + semis),
    symbol: transposeChart(c.symbol, semis),
  }
}

const signed = (n: number) => (n > 0 ? `+${n}` : String(n))

const BASS_TUNINGS = [43, 38, 33, 28]

/** The whole arrangement as AlphaTex. */
export function backingTex(o: BackingOptions): string {
  const choruses = Math.max(1, Math.min(16, Math.round(o.choruses)))
  const chart = o.bars
  if (!chart.length) return ''
  const total = chart.length * choruses
  const keyStep = Math.round(o.keyStep ?? 0)
  const barQ = barQuarters(o.style)
  const [num, den] = meterOf(o.style)
  const flat: ChartBar[] = Array.from({ length: total }, (_, i) => {
    const bar = chart[i % chart.length]!
    const semis = Math.floor(i / chart.length) * keyStep
    return semis ? { ...bar, chords: bar.chords.map((c) => shiftChord(c, semis)) } : bar
  })
  // Segments over the whole song, to look ahead for approach notes.
  interface Seg {
    bar: number
    start: number
    len: number
    chord: ChartChord
  }
  const segs: Seg[] = []
  flat.forEach((bar, b) => {
    const lens = barLengths(bar.chords.length, o.style)
    let start = 0
    bar.chords.slice(0, lens.length).forEach((chord, i) => {
      segs.push({ bar: b, start, len: lens[i]!, chord })
      start += lens[i]!
    })
  })

  // Drums: the same bar every time.
  const drums: Ev[][] = flat.map(() => drumBar(o.style))

  // Bass.
  const bassTunings = o.bassTunings ?? BASS_TUNINGS
  const bassBars: Ev[][] = flat.map(() => [])
  let last = BASS_LOW + 5
  segs.forEach((seg, i) => {
    const next = segs[(i + 1) % segs.length]!.chord
    const nextRoot = next.bass ?? next.root
    const rootPc = seg.chord.bass ?? seg.chord.root
    const steps = clip(bassPattern(o.style), seg.len, (q) => step(q, null))
    // A walking line ends each short chord on the way to the next one.
    if (
      (o.style === 'swing' || o.style === 'blues' || o.style === 'waltz') &&
      seg.len < barQ &&
      steps.length > 1
    )
      steps[steps.length - 1] = { q: steps.at(-1)!.q, tone: 'A' }
    for (const s of steps) {
      if (s.tone === null) {
        bassBars[seg.bar]!.push({ q: s.q, notes: null })
        continue
      }
      let pc: number
      if (s.tone === 'A') {
        // Approach from a half step below the next root; the fifth if it is the same chord.
        pc = nextRoot === rootPc ? pcOf(rootPc + 7) : pcOf(nextRoot - 1)
      } else {
        pc = pcOf(
          (s.tone === 'R' ? rootPc : seg.chord.root) + semisFor(s.tone, seg.chord.intervals),
        )
      }
      const pitch = nearestBass(pc, s.tone === 'R' ? last : last)
      last = pitch
      bassBars[seg.bar]!.push({ q: s.q, notes: [pitch] })
    }
  })

  // Chords.
  const compBars: Ev[][] = flat.map(() => [])
  const labels = new Map<string, string>()
  let prev: number[] | null = null
  segs.forEach((seg) => {
    const voicing =
      o.style === 'metal'
        ? powerChord(seg.chord.root)
        : compVoicing(prev, seg.chord.root, seg.chord.intervals)
    prev = voicing
    const events = clip(
      compPattern(o.style).map(([q, h]) => ({ q, h })),
      seg.len,
      (q) => ({ q, h: false }),
    )
    let named = false
    for (const e of events) {
      const bar = compBars[seg.bar]!
      if (e.h && !named) {
        labels.set(`${seg.bar}:${bar.length}`, seg.chord.symbol)
        named = true
      }
      bar.push({ q: e.q, notes: e.h ? voicing : null })
    }
  })

  // "Chorus 2 (key +5, 130 bpm) · A": the chorus, its key and tempo moves, the chart's sections.
  const tempoStep = Math.round(o.tempoStep ?? 0)
  const off = o.countIn ? 1 : 0
  const sections = new Map<number, string>()
  const tempos = new Map<number, number>()
  if (off) sections.set(0, 'Count-in')
  flat.forEach((bar, i) => {
    const c = Math.floor(i / chart.length)
    const start = i % chart.length === 0
    const moves = [
      keyStep && c > 0 ? `key ${signed(pcOf(c * keyStep + 6) - 6)}` : '',
      tempoStep && c > 0 ? `${chorusTempo(o.tempo, tempoStep, c)} bpm` : '',
    ].filter(Boolean)
    const head = start ? `Chorus ${c + 1}${moves.length ? ` (${moves.join(', ')})` : ''}` : ''
    const parts = [head, bar.section ?? ''].filter(Boolean)
    if (parts.length) sections.set(i + off, parts.join(' · '))
    if (start && tempoStep && c > 0) tempos.set(i + off, chorusTempo(o.tempo, tempoStep, c))
  })
  if (off) {
    drums.unshift(countInBar(o.style))
    bassBars.unshift([{ q: barQ, notes: null }])
    compBars.unshift([{ q: barQ, notes: null }])
    const moved = [...labels].map(([k, v]) => {
      const [b, e] = k.split(':')
      return [`${Number(b) + 1}:${e}`, v] as const
    })
    labels.clear()
    for (const [k, v] of moved) labels.set(k, v)
  }

  const comp = COMP_INSTRUMENTS.find((c) => c.id === o.comp) ?? COMP_INSTRUMENTS[0]!
  const bassNames = bassTunings.map((p) => model.Tuning.getTextForTuning(p, true))
  const open = openPitches(bassTunings)
  const bassNote = (notes: number[]) => {
    const pos = placePitch(bassTunings, notes[0]!, 1, 14)
    return pos ? `${pos.fret}.${bassTunings.length - pos.string + 1}` : 'r'
  }
  void open

  const tracks: Track[] = [
    {
      name: 'Drums',
      header: [
        `\\title "${esc(o.title)}"`,
        `\\tempo ${clampTempo(o.tempo)}`,
        `\\track "Drums" { ${trackProps(0, o.mix?.drums)} }`,
        '\\staff {score}',
        '\\instrument percussion',
        `\\ts (${num} ${den})`,
      ],
      bars: drums,
      note: (n) => (n.length === 1 ? String(n[0]) : `(${n.join(' ')})`),
    },
    {
      name: 'Bass',
      header: [
        `\\track "Bass" { ${trackProps(33, o.mix?.bass)} }`,
        '\\staff {score tabs}',
        `\\tuning (${bassNames.join(' ')})`,
      ],
      bars: bassBars,
      note: bassNote,
    },
    {
      name: 'Chords',
      header: [
        `\\track "Chords" { ${trackProps(comp.program, o.mix?.chords)} }`,
        '\\staff {score}',
      ],
      bars: compBars,
      note: (n) => (n.length === 1 ? texPitch(n[0]!) : `(${n.map(texPitch).join(' ')})`),
      labels,
    },
  ]
  return tracks.map((t, i) => emitTrack(t, sections, i === 0, tempos)).join('\n')
}
