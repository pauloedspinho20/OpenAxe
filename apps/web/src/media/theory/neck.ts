/**
 * Where a scale or chord sits on the neck (issue #519). Pure. `tunings` is
 * alphaTab's list (highest string first); fold a capo in by adding it to each
 * tuning, so frets come out as written on the tab.
 */
import { openPitches, type FretPos } from '../tabs/fretboard'
import { pc } from './pitch'

/** A note to highlight. `string` is alphaTab's numbering: 1 = lowest. */
export interface NeckNote {
  string: number
  fret: number
  /** Degree label, e.g. "b3" or "R". */
  degree: string
  root: boolean
}

export interface PitchSet {
  /** Pitch class -> degree label ("1" is the root). */
  degrees: ReadonlyMap<number, string>
  rootPc: number
}

export function pitchSet(
  rootPc: number,
  degrees: readonly { pc: number; label: string }[],
): PitchSet {
  const m = new Map<number, string>()
  for (const d of degrees) if (!m.has(d.pc)) m.set(d.pc, d.label)
  return { degrees: m, rootPc }
}

const mark = (set: PitchSet, string: number, fret: number, pitch: number): NeckNote | null => {
  const label = set.degrees.get(pc(pitch))
  if (label === undefined) return null
  const root = pc(pitch) === set.rootPc
  return { string, fret, degree: root ? 'R' : label, root }
}

/** Every note of the set on the whole neck, 0..maxFret. */
export function allNotes(tunings: readonly number[], set: PitchSet, maxFret: number): NeckNote[] {
  const open = openPitches(tunings)
  const out: NeckNote[] = []
  for (let s = 1; s < open.length; s++)
    for (let f = 0; f <= maxFret; f++) {
      const n = mark(set, s, f, open[s]! + f)
      if (n) out.push(n)
    }
  return out
}

/**
 * Position boxes: the neck split into `scalePitches.length` playable shapes,
 * each with `perString` consecutive scale notes on every string (3 for
 * seven-note scales, 2 for pentatonics). Box 1 starts on the root on the
 * lowest string and box k on the k-th degree above it. Boxes can reach past
 * `maxFret`; those are dropped an octave when they fit.
 */
export function positionBoxes(
  tunings: readonly number[],
  set: PitchSet,
  perString: number,
  maxFret: number,
): NeckNote[][] {
  const open = openPitches(tunings)
  const strings = open.length - 1
  if (strings < 1 || set.degrees.size === 0) return []
  // Scale pitches ascending over a generous range above the lowest string.
  const lowest = open[1]!
  const pitches: number[] = []
  for (let p = lowest; p <= lowest + 12 * 6; p++) if (set.degrees.has(pc(p))) pitches.push(p)
  const rootAt = Math.max(
    0,
    pitches.findIndex((p) => pc(p) === set.rootPc),
  )

  const boxes: NeckNote[][] = []
  const count = set.degrees.size
  for (let k = 0; k < count; k++) {
    let at = rootAt + k
    const box: NeckNote[] = []
    let last = -1
    for (let s = 1; s <= strings; s++) {
      // First scale pitch playable on this string and above the previous note.
      while (pitches[at]! < Math.max(open[s]!, last + 1)) at++
      for (let i = 0; i < perString; i++) {
        const p = pitches[at + i]
        if (p === undefined) break
        const n = mark(set, s, p - open[s]!, p)
        if (n) box.push(n)
        last = p
      }
      at += perString
    }
    const min = Math.min(...box.map((n) => n.fret))
    const shift = min >= 12 ? 12 : 0
    const shifted = box.map((n) => ({ ...n, fret: n.fret - shift }))
    if (shifted.every((n) => n.fret <= maxFret)) boxes.push(shifted)
  }
  return boxes
}

/**
 * An arpeggio to play (issue #522): the chord tones climbing two octaves
 * from the root on the lowest string, each on the lowest string that reaches
 * it inside the 5-fret window around that root (one hand position, like a
 * scale box), then back down. Notes the window can't reach are skipped.
 */
export function arpeggioPath(
  tunings: readonly number[],
  pcs: ReadonlySet<number>,
  rootPc: number,
  octaves = 2,
): FretPos[] {
  const open = openPitches(tunings)
  const strings = open.length - 1 // index 1 = lowest string
  if (strings < 1 || pcs.size === 0) return []
  const start = pc(rootPc - open[1]!)
  const lo = Math.max(0, start - 1)
  const hi = start + 4
  const from = open[1]! + start
  const up: FretPos[] = []
  for (let p = from; p <= from + 12 * octaves; p++) {
    if (!pcs.has(pc(p))) continue
    for (let s = 1; s <= strings; s++) {
      const f = p - open[s]!
      if (f >= lo && f <= hi) {
        up.push({ string: s, fret: f })
        break
      }
    }
  }
  return [...up, ...up.slice(0, -1).reverse()]
}

/**
 * CAGED shapes (issue #522): the five positions named after the open chord
 * forms of the major key (C, A, G, E, D, up the neck). Each is a five-fret
 * window placed from where the major tonic sits on the lowest string; in C:
 * C 0–4, A 2–6, G 5–9, E 7–11, D 10–14. A note that fits on two strings is
 * kept on the higher one (the stretch is dropped), as the shapes are played.
 * `majorPc` is the major key's tonic (the relative major for a minor scale).
 * Standard-shaped six-string tunings only: elsewhere the names mean nothing.
 */
const CAGED: readonly [string, number][] = [
  ['C', 4],
  ['A', 6],
  ['G', 9],
  ['E', 11],
  ['D', 14],
]

export function cagedBoxes(
  tunings: readonly number[],
  set: PitchSet,
  majorPc: number,
  maxFret: number,
): { shape: string; notes: NeckNote[] }[] {
  const open = openPitches(tunings)
  if (open.length - 1 !== 6) return []
  const r = pc(majorPc - open[1]!)
  const out: { shape: string; notes: NeckNote[]; start: number }[] = []
  for (const [shape, offset] of CAGED) {
    let start = (r + offset) % 12
    if (start + 4 > maxFret) start -= 12
    if (start < 0) continue
    const notes: NeckNote[] = []
    const seen = new Map<number, number>()
    for (let s = 1; s < open.length; s++)
      for (let f = start; f <= start + 4; f++) {
        const p = open[s]! + f
        const n = mark(set, s, f, p)
        if (!n) continue
        // Same pitch already on the string below: keep this one, drop the stretch there.
        const prev = seen.get(p)
        if (prev !== undefined) notes.splice(prev, 1)
        seen.clear()
        notes.forEach((x, i) => seen.set(open[x.string]! + x.fret, i))
        seen.set(p, notes.length)
        notes.push(n)
      }
    out.push({ shape, notes, start })
  }
  return out.sort((a, b) => a.start - b.start).map(({ shape, notes }) => ({ shape, notes }))
}
