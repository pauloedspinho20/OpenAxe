/**
 * Circle of fifths (issue #522). Twelve slots clockwise from C at the top,
 * each a fifth above the last; the outer ring holds the major keys, the
 * inner ring their relative minors. Pure.
 */
import { diatonicChords, type KeyChord } from './harmony'
import { pc } from './pitch'

/** Major key names, clockwise from the top. */
export const MAJOR_KEYS = ['C', 'G', 'D', 'A', 'E', 'B', 'F♯', 'D♭', 'A♭', 'E♭', 'B♭', 'F'] as const
/** Relative minor names, slot for slot (spelled as minor keys usually are). */
export const MINOR_KEYS = ['A', 'E', 'B', 'F♯', 'C♯', 'G♯', 'E♭', 'B♭', 'F', 'C', 'G', 'D'] as const

export type Ring = 'major' | 'minor'

/** Slot (0 = top) of a pitch class on a ring. */
export const slotOf = (p: number, ring: Ring) => pc((ring === 'major' ? p : p + 3) * 7)

/** Pitch class of a slot's key. */
export const pcOf = (slot: number, ring: Ring) => pc(slot * 7 + (ring === 'major' ? 0 : 9))

/**
 * The bottom of the circle is where sharps meet flats: F♯ major (6♯) is the
 * same slot as E♭ minor (6♭). Each side is spelled from its own key there.
 */
const flatSide = (slot: number, ring: Ring) => pc(slot) === 6 && ring === 'minor'

/** "3♯", "2♭" or "no sharps or flats" for a key. */
export function keySignature(
  slot: number,
  ring: Ring = 'major',
): { count: number; sign: '♯' | '♭' | ''; text: string } {
  const s = pc(slot)
  if (s === 0) return { count: 0, sign: '', text: 'no sharps or flats' }
  if (flatSide(s, ring)) return { count: 6, sign: '♭', text: '6 flats' }
  if (s <= 6) return { count: s, sign: '♯', text: `${s} sharp${s > 1 ? 's' : ''}` }
  const n = 12 - s
  return { count: n, sign: '♭', text: `${n} flat${n > 1 ? 's' : ''}` }
}

export interface CircleKey {
  slot: number
  ring: Ring
  /** Display name, e.g. "B♭" or "Gm". */
  name: string
}

export const keyName = (slot: number, ring: Ring) =>
  ring === 'major' ? MAJOR_KEYS[pc(slot)]! : `${MINOR_KEYS[pc(slot)]!}m`

/** The keys closest to this one: relative, dominant, subdominant and parallel. */
export function relatedKeys(slot: number, ring: Ring): { role: string; key: CircleKey }[] {
  const other: Ring = ring === 'major' ? 'minor' : 'major'
  const k = (s: number, r: Ring): CircleKey => ({ slot: pc(s), ring: r, name: keyName(s, r) })
  const tonic = pcOf(slot, ring)
  const relative = k(slot, other)
  if (flatSide(slot, ring)) relative.name = 'G♭'
  return [
    { role: ring === 'major' ? 'Relative minor' : 'Relative major', key: relative },
    { role: 'Dominant (V)', key: k(slot + 1, ring) },
    { role: 'Subdominant (IV)', key: k(slot - 1, ring) },
    {
      role: ring === 'major' ? 'Parallel minor' : 'Parallel major',
      key: k(slotOf(tonic, other), other),
    },
  ]
}

export interface PlacedChord extends KeyChord {
  /** Where the chord sits: majors on the outer ring, minors and diminished inside. */
  slot: number
  ring: Ring
}

/**
 * The key's triads with their place on the circle. A diminished chord takes
 * the inner slot of the minor chord on the same root (B° where Bm sits),
 * which keeps the seven of them in one wedge of three slots.
 */
export function placedChords(ring: Ring, rootName: string): PlacedChord[] {
  return diatonicChords(rootName, ring === 'major' ? 'major' : 'minor').map((c) => {
    const inner = c.quality === 'm' || c.quality === 'dim'
    const r: Ring = inner ? 'minor' : 'major'
    return { ...c, ring: r, slot: slotOf(c.root, r) }
  })
}
