/**
 * Study quizzes for the THEORY view (issue #519). Pure: the random source is
 * injected so tests are deterministic.
 */
import { noteName, openPitches } from '../tabs/fretboard'
import { parseDegree, parseRoot, pc, ROOT_NAMES, spell } from './pitch'

export type Rng = () => number

const pick = <T>(list: readonly T[], rng: Rng): T => list[Math.floor(rng() * list.length)]!

/** Sharp spellings, for "find this note" prompts. */
const NOTE_NAMES = ['C', 'C♯', 'D', 'E♭', 'E', 'F', 'F♯', 'G', 'A♭', 'A', 'B♭', 'B']

export interface NoteChallenge {
  /** alphaTab string number: 1 = lowest. */
  string: number
  /** The open string's name, e.g. "A". */
  stringName: string
  pc: number
  name: string
}

/** "Find this note on this string." `tunings` is alphaTab's list (highest first). */
export function noteChallenge(
  tunings: readonly number[],
  rng: Rng,
  last?: NoteChallenge,
): NoteChallenge {
  const open = openPitches(tunings)
  for (let i = 0; i < 20; i++) {
    const string = 1 + Math.floor(rng() * tunings.length)
    const p = Math.floor(rng() * 12)
    if (last && last.string === string && last.pc === p) continue
    return { string, stringName: noteName(open[string]!, false), pc: p, name: NOTE_NAMES[p]! }
  }
  return { string: 1, stringName: noteName(open[1]!, false), pc: 0, name: 'C' }
}

/** Is the fret a correct answer to the challenge? */
export function checkNote(tunings: readonly number[], c: NoteChallenge, fret: number): boolean {
  return pc(openPitches(tunings)[c.string]! + fret) === c.pc
}

/** Every fret (0..maxFret) on the challenge's string that answers it. */
export function noteAnswers(
  tunings: readonly number[],
  c: NoteChallenge,
  maxFret: number,
): number[] {
  const out: number[] = []
  for (let f = 0; f <= maxFret; f++) if (checkNote(tunings, c, f)) out.push(f)
  return out
}

export interface DegreeChallenge {
  root: string
  /** e.g. "♭3". */
  degree: string
  answer: string
  options: string[]
}

const DEGREES = ['2', 'b3', '3', '4', 'b5', '5', 'b6', '6', 'b7', '7']
const pretty = (d: string) => d.replace(/b/g, '♭').replace(/#/g, '♯')

/** "What is the ♭3 of A?" with four spelled options. */
export function degreeChallenge(rng: Rng): DegreeChallenge {
  const root = pick(ROOT_NAMES, rng)
  const degree = pick(DEGREES, rng)
  const r = parseRoot(root)!
  const answer = spell(r, parseDegree(degree))
  const options = new Set([answer])
  // Distractors: the same degree spelled for neighbouring pitches, and other degrees.
  let guard = 0
  while (options.size < 4 && guard++ < 50) {
    const other = spell(r, parseDegree(pick(DEGREES, rng)))
    if (pc(parseRoot(other)?.pc ?? -1) !== pc(parseRoot(answer)?.pc ?? -2)) options.add(other)
  }
  const list = [...options]
  for (let i = list.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1))
    ;[list[i], list[j]] = [list[j]!, list[i]!]
  }
  return { root, degree: pretty(degree), answer, options: list }
}

export interface Score {
  right: number
  total: number
  streak: number
  best: number
}

export const emptyScore = (): Score => ({ right: 0, total: 0, streak: 0, best: 0 })

export function record(s: Score, correct: boolean): Score {
  const streak = correct ? s.streak + 1 : 0
  return {
    right: s.right + (correct ? 1 : 0),
    total: s.total + 1,
    streak,
    best: Math.max(s.best, streak),
  }
}
