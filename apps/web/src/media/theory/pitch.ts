/**
 * Key-aware note spelling (issue #519). A scale degree like "b3" is spelled
 * by letter, so D♭ major reads D♭ E♭ F G♭ A♭ B♭ C rather than C♯ D♯ ... The
 * glyphs match tabs/chords.ts (♯ / ♭).
 */

const LETTERS = ['C', 'D', 'E', 'F', 'G', 'A', 'B'] as const
const LETTER_PC = [0, 2, 4, 5, 7, 9, 11]
/** Semitones of the major scale degrees 1..7. */
const MAJOR = [0, 2, 4, 5, 7, 9, 11]

export const pc = (n: number) => ((n % 12) + 12) % 12

export interface Root {
  /** Index into C D E F G A B. */
  letter: number
  /** Pitch class 0..11. */
  pc: number
  name: string
}

/** The twelve roots offered in the UI, spelled the usual way. */
export const ROOT_NAMES = ['C', 'D♭', 'D', 'E♭', 'E', 'F', 'F♯', 'G', 'A♭', 'A', 'B♭', 'B'] as const

const accidental = (n: number) =>
  n === 0 ? '' : n > 0 ? (n === 2 ? '𝄪' : '♯'.repeat(n)) : '♭'.repeat(-n)

/** Parses "C", "F#", "Bb", "E♭". Null when it is not a note name. */
export function parseRoot(name: string): Root | null {
  const m = /^([A-Ga-g])([#♯b♭]*)$/.exec(name.trim())
  if (!m) return null
  const letter = LETTERS.indexOf(m[1]!.toUpperCase() as (typeof LETTERS)[number])
  const acc = [...m[2]!].reduce((a, ch) => a + (ch === '#' || ch === '♯' ? 1 : -1), 0)
  return { letter, pc: pc(LETTER_PC[letter]! + acc), name: `${LETTERS[letter]}${accidental(acc)}` }
}

export interface Degree {
  /** 1-based scale degree number (1..13). */
  num: number
  /** Semitones above the root (may exceed 11 for 9, 11, 13). */
  semis: number
  /** Label as written, e.g. "b3". */
  label: string
}

/** "1", "b3", "#4", "bb7" -> Degree. */
export function parseDegree(label: string): Degree {
  const m = /^([#b]*)(\d+)$/.exec(label)
  if (!m) throw new Error(`Bad scale degree: ${label}`)
  const num = Number(m[2])
  const acc = [...m[1]!].reduce((a, ch) => a + (ch === '#' ? 1 : -1), 0)
  const octave = Math.floor((num - 1) / 7)
  return { num, semis: MAJOR[(num - 1) % 7]! + octave * 12 + acc, label }
}

/** Spells the note `degree` above `root`. */
export function spell(root: Root, degree: Degree): string {
  const letter = (root.letter + degree.num - 1) % 7
  const natural = LETTER_PC[letter]!
  let diff = pc(root.pc + degree.semis) - natural
  if (diff > 6) diff -= 12
  if (diff < -6) diff += 12
  return `${LETTERS[letter]}${accidental(diff)}`
}
