/**
 * Guitar voicing families (issue #522): drop-2 and drop-3 four-note chords,
 * shell voicings (root, 3rd, 7th) and triads in every inversion on each set
 * of strings. Pure. `tunings` is alphaTab's list (highest first); `frets`
 * come out lowest string first, -1 for a muted string, like `Voicing`.
 */
import type { Voicing } from '../tabs/chords'
import { openPitches } from '../tabs/fretboard'
import { pc } from './pitch'

export type VoicingFamily = 'common' | 'drop2' | 'drop3' | 'shell' | 'triads'

export const VOICING_FAMILIES: readonly { id: VoicingFamily; label: string; hint: string }[] = [
  { id: 'common', label: 'Common shapes', hint: 'Open chords and movable barre shapes' },
  {
    id: 'drop2',
    label: 'Drop 2',
    hint: 'Close voicing with the 2nd note from the top dropped an octave: four adjacent strings',
  },
  {
    id: 'drop3',
    label: 'Drop 3',
    hint: 'The 3rd note from the top dropped an octave: bass, a skipped string, then three',
  },
  { id: 'shell', label: 'Shells', hint: 'Root, 3rd and 7th: the jazz comping core' },
  { id: 'triads', label: 'Triads by string set', hint: 'Each inversion on three adjacent strings' },
]

const INV = ['root position', '1st inversion', '2nd inversion', '3rd inversion']

/** Longest stretch allowed between the lowest and highest fretted note. */
const SPAN = 4

/**
 * Places pitch classes `pcs` (low to high) on `strings` (1 = lowest, same
 * order): each note above the last, within a four-fret span, as low on the
 * neck as it goes. Null when it does not fit under `maxFret`.
 */
export function place(
  open: readonly number[],
  strings: readonly number[],
  pcs: readonly number[],
  maxFret: number,
): number[] | null {
  const first = strings[0]!
  for (let f0 = 0; f0 <= maxFret; f0++) {
    if (pc(open[first]! + f0) !== pcs[0]) continue
    const frets = [f0]
    let last = open[first]! + f0
    let ok = true
    for (let i = 1; i < pcs.length; i++) {
      const s = strings[i]!
      let p = Math.max(last + 1, open[s]!)
      while (pc(p) !== pcs[i]) p++
      const f = p - open[s]!
      if (f > maxFret) {
        ok = false
        break
      }
      frets.push(f)
      last = p
    }
    if (!ok) continue
    // Open strings count too: an open E under a shape at fret 11 is not playable.
    if (Math.max(...frets) - Math.min(...frets) <= SPAN) return frets
  }
  return null
}

/** The chord's distinct pitch classes above the root, in chord order. */
const tonesOf = (root: number, intervals: readonly number[]) => [
  ...new Set(intervals.map((i) => pc(root + i))),
]

/** Guitar string numbers (1 = highest) for display, e.g. "strings 4–1". */
const stringsLabel = (strings: readonly number[], count: number) => {
  const hi = count - strings[0]! + 1
  const lo = count - strings.at(-1)! + 1
  return `strings ${hi}–${lo}`
}

function toVoicing(
  frets: number[],
  strings: readonly number[],
  count: number,
  shape: string,
): Voicing {
  const all = Array.from({ length: count }, () => -1)
  strings.forEach((s, i) => (all[s - 1] = frets[i]!))
  return { frets: all, shape }
}

/**
 * Voicings of one family for a chord. `root` is the pitch class as written
 * (the capo already taken off), `intervals` the chord's semitones.
 */
export function familyVoicings(
  family: Exclude<VoicingFamily, 'common'>,
  tunings: readonly number[],
  root: number,
  intervals: readonly number[],
  maxFret = 15,
): Voicing[] {
  const open = openPitches(tunings)
  const n = open.length - 1
  const tones = tonesOf(root, intervals)
  const out: Voicing[] = []
  const add = (strings: number[], pcs: number[], name: string) => {
    if (strings.some((s) => s < 1 || s > n)) return
    const frets = place(open, strings, pcs, maxFret)
    if (frets) out.push(toVoicing(frets, strings, n, `${name} · ${stringsLabel(strings, n)}`))
  }
  const windows = (size: number, gaps: number[]) =>
    Array.from({ length: n }, (_, i) => [i + 1, ...gaps.map((g) => i + 1 + g)]).filter(
      (w) => w.length === size && w.at(-1)! <= n,
    )

  if (family === 'drop2' || family === 'drop3') {
    if (tones.length !== 4) return []
    for (let k = 0; k < 4; k++) {
      // Close position, inversion k, low to high.
      const [a, b, c, d] = [...tones.slice(k), ...tones.slice(0, k)]
      const pcs = family === 'drop2' ? [c!, a!, b!, d!] : [b!, a!, c!, d!]
      const sets = family === 'drop2' ? windows(4, [1, 2, 3]) : windows(4, [2, 3, 4])
      for (const set of sets)
        add(set, pcs, `${family === 'drop2' ? 'Drop 2' : 'Drop 3'}, ${INV[k]}`)
    }
  } else if (family === 'triads') {
    const triad = tones.slice(0, 3)
    if (triad.length !== 3) return []
    for (let k = 0; k < 3; k++) {
      const pcs = [...triad.slice(k), ...triad.slice(0, k)]
      for (const set of windows(3, [1, 2]))
        add(set, pcs, INV[k]![0]!.toUpperCase() + INV[k]!.slice(1))
    }
  } else {
    // Shells: root in the bass, then the 3rd (or sus note) and the 7th.
    const has = (i: number) => intervals.some((x) => pc(x) === i)
    const third = [4, 3, 5, 2].find(has)
    const seventh = [10, 11, 9].find(has)
    if (third === undefined || seventh === undefined) return []
    const r = pc(root)
    const t3 = pc(root + third)
    const t7 = pc(root + seventh)
    // Root on the lowest string: R, (skip), 7, 3. Root on the next one: R, 3, 7.
    add([1, 3, 4], [r, t7, t3], 'Shell R–7–3')
    add([2, 3, 4], [r, t3, t7], 'Shell R–3–7')
    add([2, 4, 5], [r, t7, t3], 'Shell R–7–3')
  }
  return out.sort((x, y) => lowest(x) - lowest(y))
}

const lowest = (v: Voicing) => Math.min(...v.frets.filter((f) => f >= 0))

/** Which families make sense for a chord (drop voicings need four notes). */
export function familiesFor(intervals: readonly number[]): VoicingFamily[] {
  const n = new Set(intervals.map(pc)).size
  const has7 = intervals.some((x) => [9, 10, 11].includes(pc(x)))
  return VOICING_FAMILIES.map((f) => f.id).filter(
    (id) =>
      id === 'common' ||
      ((id === 'drop2' || id === 'drop3') && n === 4) ||
      (id === 'shell' && has7) ||
      (id === 'triads' && n >= 3),
  )
}
