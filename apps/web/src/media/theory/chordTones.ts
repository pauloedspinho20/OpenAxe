/**
 * Chord-tone naming (issue #519): interval labels that read like a chord
 * symbol (9, ♯11, 13 rather than 2, ♭5, 6 once there is a seventh), their
 * spelling in a key, and keyboard inversions. Pure.
 */
import { parseDegree, parseRoot, pc, spell } from './pitch'

/** Degree label per tone of a chord, as written in theory books ("R", "♭3", "9"...). */
export function chordToneLabels(intervals: readonly number[]): string[] {
  const has = (s: number) => intervals.some((i) => pc(i) === s)
  const seventh = has(10) || has(11)
  const third = has(3) || has(4)
  const diminished = has(3) && has(6) && has(9) && !seventh
  return intervals.map((i) => {
    switch (pc(i)) {
      case 0:
        return 'R'
      case 1:
        return '♭9'
      case 2:
        return seventh || (third && i >= 12) || (third && !has(5)) ? '9' : '2'
      case 3:
        return has(4) ? '♯9' : '♭3'
      case 4:
        return '3'
      case 5:
        return seventh && third ? '11' : '4'
      case 6:
        return has(7) ? '♯11' : '♭5'
      case 7:
        return '5'
      case 8:
        return has(7) ? '♭13' : '♯5'
      case 9:
        return diminished ? '♭♭7' : seventh ? '13' : '6'
      case 10:
        return '♭7'
      default:
        return '7'
    }
  })
}

/** Label -> degree string understood by `parseDegree` ("♭9" -> "b9", "R" -> "1"). */
const toDegree = (label: string) =>
  label === 'R' ? '1' : label.replace(/♭/g, 'b').replace(/♯/g, '#')

/** The chord's tones spelled from `rootName`, e.g. Cm7♭5 -> C E♭ G♭ B♭. */
export function chordToneNames(rootName: string, intervals: readonly number[]): string[] {
  const root = parseRoot(rootName)
  if (!root) return []
  return chordToneLabels(intervals).map((l) => spell(root, parseDegree(toDegree(l))))
}

const EXTENSIONS = new Set(['♭9', '9', '♯9', '11', '♯11', '♭13', '13'])

/** Semitones with 9ths, 11ths and 13ths written above the octave, as they are voiced. */
export function spreadExtensions(intervals: readonly number[]): number[] {
  const labels = chordToneLabels(intervals)
  return intervals.map((i, k) => (EXTENSIONS.has(labels[k]!) && i < 12 ? i + 12 : i))
}

/**
 * A keyboard voicing: semitones above the root for inversion `k` (0 = root
 * position). The k lowest tones move up an octave, so the bass changes.
 */
export function invert(intervals: readonly number[], k: number): number[] {
  const sorted = spreadExtensions(intervals).sort((a, b) => a - b)
  const n = Math.max(0, Math.min(sorted.length - 1, Math.round(k)))
  return [...sorted.slice(n), ...sorted.slice(0, n).map((i) => i + 12)]
}

export const INVERSION_NAMES = ['Root position', '1st inversion', '2nd inversion', '3rd inversion']
