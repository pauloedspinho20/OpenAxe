/**
 * Ear training (issue #522): random interval and chord-quality questions,
 * heard through the THEORY audio preview. Pure, so the questions are tested
 * with a seeded random source.
 */
import { QUALITIES } from '../tabs/chords'
import type { AuditionStep } from './audition'

export type EarKind = 'intervals' | 'chords'

export const INTERVALS: readonly { semis: number; label: string }[] = [
  { semis: 1, label: 'm2' },
  { semis: 2, label: 'M2' },
  { semis: 3, label: 'm3' },
  { semis: 4, label: 'M3' },
  { semis: 5, label: 'P4' },
  { semis: 6, label: 'Tritone' },
  { semis: 7, label: 'P5' },
  { semis: 8, label: 'm6' },
  { semis: 9, label: 'M6' },
  { semis: 10, label: 'm7' },
  { semis: 11, label: 'M7' },
  { semis: 12, label: 'Octave' },
]

/** The chord qualities asked about: the common triads and sevenths. */
export const EAR_CHORDS = ['', 'm', 'dim', 'aug', '7', 'maj7', 'm7', 'm7♭5'].map((id) =>
  QUALITIES.find((q) => q.id === id)!,
)

export interface EarQuestion {
  kind: EarKind
  /** What to play: intervals melodic then together, chords arpeggiated then together. */
  steps: AuditionStep[]
  answer: string
  choices: readonly string[]
}

const pick = <T>(items: readonly T[], rand: () => number): T =>
  items[Math.min(items.length - 1, Math.floor(rand() * items.length))]!

export function earQuestion(kind: EarKind, rand: () => number = Math.random): EarQuestion {
  // Root between G2 and G3: low enough for a guitar, high enough to hear clearly.
  const root = 43 + Math.floor(rand() * 13)
  if (kind === 'intervals') {
    const iv = pick(INTERVALS, rand)
    const notes = [root, root + iv.semis]
    return {
      kind,
      answer: iv.label,
      choices: INTERVALS.map((i) => i.label),
      steps: [
        { notes: [notes[0]!], at: 0, length: 0.8 },
        { notes: [notes[1]!], at: 0.7, length: 0.8 },
        { notes, at: 1.6, length: 1.4 },
      ],
    }
  }
  const q = pick(EAR_CHORDS, rand)
  const notes = q.intervals.map((i) => root + i)
  return {
    kind,
    answer: q.label,
    choices: EAR_CHORDS.map((c) => c.label),
    steps: [
      ...notes.map((n, i) => ({ notes: [n], at: i * 0.35, length: 0.6 })),
      { notes, at: notes.length * 0.35 + 0.2, length: 1.6 },
    ],
  }
}
