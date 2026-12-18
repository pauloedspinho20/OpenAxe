import type { ProjectedFingertip } from './neckTracker'

export type FingeringVerdict = 'correct' | 'wrong_position' | 'wrong_finger' | 'not_sure'

export interface ExpectedFingering {
  /** 1-based string number (1 = lowest string). */
  string: number
  fret: number
  finger?: 1 | 2 | 3 | 4
}

export interface FingeringCheckResult {
  verdict: FingeringVerdict
  /** Never true for 'not_sure' (PRD §6.5 T3). */
  countsAsMiss: boolean
  detected?: {
    string: number
    fret: number
    finger: 1 | 2 | 3 | 4
    confidence: number
  }
  reason: string
}

/** Standard E-A-D-G-B-E open string MIDI pitches (1-based index: [0]=unused, [1]=E2=40..[6]=E4=64). */
export const STANDARD_GUITAR_OPEN_MIDI: readonly number[] = [40, 45, 50, 55, 59, 64]

/**
 * Lists every valid `(string, fret)` position on the neck that produces `midiNote`
 * (PRD §6.5 T4: pitch limits the candidate positions; video chooses between them).
 */
export function pitchCandidatePositions(
  midiNote: number,
  openStringMidi: readonly number[] = STANDARD_GUITAR_OPEN_MIDI,
  maxFrets = 24,
): Array<{ string: number; fret: number }> {
  const candidates: Array<{ string: number; fret: number }> = []
  for (let i = 0; i < openStringMidi.length; i++) {
    const fret = midiNote - openStringMidi[i]!
    if (fret >= 0 && fret <= maxFrets) {
      candidates.push({ string: i + 1, fret })
    }
  }
  return candidates
}

/**
 * Audio + video fingering check for a single played note (PRD §6.5 T3, T4).
 * - Pitch narrows possible `(string, fret)` locations.
 * - Video fingertips pick the closest high-confidence candidate.
 * - If confidence is too low or occluded, returns `'not_sure'` (`countsAsMiss: false`).
 *
 * `expected` takes every position that would be right: a scale shown across the
 * whole neck often has the same note in two or three places.
 */
export function checkSingleNoteFingering(params: {
  expected: ExpectedFingering | readonly ExpectedFingering[]
  detectedMidiNote: number
  fingertips: readonly ProjectedFingertip[]
  openStringMidi?: readonly number[]
  minConfidence?: number
  maxFrets?: number
}): FingeringCheckResult {
  const {
    detectedMidiNote,
    fingertips,
    openStringMidi = STANDARD_GUITAR_OPEN_MIDI,
    minConfidence = 0.55,
    maxFrets = 24,
  } = params

  const expected: readonly ExpectedFingering[] = Array.isArray(params.expected)
    ? params.expected
    : [params.expected as ExpectedFingering]
  const expectedAt = (pos: { string: number; fret: number }) =>
    expected.find((e) => e.string === pos.string && e.fret === pos.fret)

  const candidates = pitchCandidatePositions(detectedMidiNote, openStringMidi, maxFrets)
  if (candidates.length === 0) {
    return {
      verdict: 'not_sure',
      countsAsMiss: false,
      reason: 'Detected pitch is outside the calibrated fretboard range.',
    }
  }

  // Open string note needs no fretting finger
  if (candidates.some((c) => c.fret === 0 && expectedAt(c))) {
    return {
      verdict: 'correct',
      countsAsMiss: false,
      reason: 'Open string matches pitch.',
    }
  }

  const usableTips = fingertips.filter((t) => t.inBounds && t.confidence >= minConfidence)
  if (usableTips.length === 0) {
    return {
      verdict: 'not_sure',
      countsAsMiss: false,
      reason: 'Fretting hand not clearly visible — not counted as a miss.',
    }
  }

  // Score each pitch-valid candidate against visible fingertips.
  // Because adjacent strings are ~7 px apart at 1 m (PRD §9), fret match is weighted strongly.
  let bestCandidate: { string: number; fret: number } | null = null
  let bestTip: ProjectedFingertip | null = null
  let bestDist = Infinity

  for (const cand of candidates) {
    for (const tip of usableTips) {
      const fretDiff = Math.abs(tip.fret - cand.fret)
      const stringDiff = Math.abs(tip.string - cand.string)
      if (fretDiff > 1 || stringDiff > 1) continue
      // Neighbouring strings are a few pixels apart, so on a tie the player
      // gets the benefit of the doubt.
      const scoreDist = fretDiff * 1.6 + stringDiff * 0.9 - (expectedAt(cand) ? 0.05 : 0)
      if (scoreDist < bestDist) {
        bestDist = scoreDist
        bestCandidate = cand
        bestTip = tip
      }
    }
  }

  if (!bestCandidate || !bestTip) {
    return {
      verdict: 'not_sure',
      countsAsMiss: false,
      reason: 'Could not confidently match a fingertip to the played pitch.',
    }
  }

  const detected = {
    string: bestCandidate.string,
    fret: bestCandidate.fret,
    finger: bestTip.finger,
    confidence: bestTip.confidence,
  }

  // Only a fingertip seen exactly there is evidence of a mistake.
  const exact = bestTip.fret === bestCandidate.fret && bestTip.string === bestCandidate.string
  const unsure = (reason: string): FingeringCheckResult => ({
    verdict: 'not_sure',
    countsAsMiss: false,
    detected,
    reason,
  })

  const hit = expectedAt(bestCandidate)
  if (!hit) {
    if (!exact) return unsure('Could not tell where on the neck the note was played.')
    const want = expected[0]!
    return {
      verdict: 'wrong_position',
      countsAsMiss: true,
      detected,
      reason: `Played on string ${bestCandidate.string} fret ${bestCandidate.fret} instead of string ${want.string} fret ${want.fret}.`,
    }
  }

  if (hit.finger !== undefined && bestTip.finger !== hit.finger) {
    if (!exact) return unsure('Right note; could not tell which finger played it.')
    return {
      verdict: 'wrong_finger',
      countsAsMiss: true,
      detected,
      reason: `Right spot, used finger ${bestTip.finger} instead of finger ${hit.finger}.`,
    }
  }

  return {
    verdict: 'correct',
    countsAsMiss: false,
    detected,
    reason: 'Correct position and finger.',
  }
}

export interface ChordCheckResult {
  verdict: FingeringVerdict
  countsAsMiss: boolean
  matchedCount: number
  expectedCount: number
  reason: string
}

/**
 * Whole chord shape verification from video fingertips, optionally confirmed by
 * polyphonic detected MIDI pitches when available (PRD §6.5 T7, #659).
 */
export function checkChordFingering(params: {
  expectedNotes: readonly ExpectedFingering[]
  fingertips: readonly ProjectedFingertip[]
  detectedMidiNotes?: readonly number[]
  openStringMidi?: readonly number[]
  minConfidence?: number
}): ChordCheckResult {
  const {
    expectedNotes,
    fingertips,
    detectedMidiNotes,
    openStringMidi = STANDARD_GUITAR_OPEN_MIDI,
    minConfidence = 0.5,
  } = params

  const frettedExpected = expectedNotes.filter((n) => n.fret > 0)
  if (frettedExpected.length === 0) {
    return {
      verdict: 'correct',
      countsAsMiss: false,
      matchedCount: 0,
      expectedCount: 0,
      reason: 'Open chord shape.',
    }
  }

  const usableTips = fingertips.filter((t) => t.inBounds && t.confidence >= minConfidence)
  if (usableTips.length < Math.ceil(frettedExpected.length * 0.5)) {
    return {
      verdict: 'not_sure',
      countsAsMiss: false,
      matchedCount: 0,
      expectedCount: frettedExpected.length,
      reason: 'Not enough fingertips visible to judge chord shape.',
    }
  }

  let matched = 0
  let fingerMismatch = false
  const used = new Set<number>()
  // A barre: one finger holds every string at its fret, but its tip is seen once.
  const barreFrets = new Set(
    frettedExpected.map((n) => n.fret).filter((f, i, all) => all.indexOf(f) !== i),
  )
  for (const target of frettedExpected) {
    const free = usableTips.filter((t) => !used.has(t.finger))
    const exact = free.find((t) => t.fret === target.fret && t.string === target.string)
    const near = free.find(
      (t) => Math.abs(t.fret - target.fret) <= 1 && Math.abs(t.string - target.string) <= 1,
    )
    const hit = exact ?? near
    if (hit) {
      used.add(hit.finger)
      matched++
      if (exact && target.finger !== undefined && exact.finger !== target.finger) {
        fingerMismatch = true
      }
    } else if (
      barreFrets.has(target.fret) &&
      usableTips.some((t) => t.finger === 1 && t.fret === target.fret)
    ) {
      matched++
    }
  }

  // Polyphonic pitch confirmation (#659). One pitch says nothing about a chord.
  if (detectedMidiNotes && detectedMidiNotes.length > 1) {
    const expectedPitches = new Set(
      expectedNotes.map((n) => (openStringMidi[n.string - 1] ?? 40) + n.fret),
    )
    if (!detectedMidiNotes.some((p) => expectedPitches.has(p))) {
      return {
        verdict: 'wrong_position',
        countsAsMiss: true,
        matchedCount: matched,
        expectedCount: frettedExpected.length,
        reason: 'Heard chord pitches do not match the expected chord.',
      }
    }
  }

  if (matched === frettedExpected.length) {
    return fingerMismatch
      ? {
          verdict: 'wrong_finger',
          countsAsMiss: true,
          matchedCount: matched,
          expectedCount: frettedExpected.length,
          reason: 'Chord shape matches, with a different finger assignment.',
        }
      : {
          verdict: 'correct',
          countsAsMiss: false,
          matchedCount: matched,
          expectedCount: frettedExpected.length,
          reason: 'Chord shape and fingering match.',
        }
  }

  // Fingers hide each other in a chord. Only call it wrong when all four are in
  // view and most of them are somewhere else.
  if (usableTips.length < 4 || matched * 2 >= frettedExpected.length) {
    return {
      verdict: 'not_sure',
      countsAsMiss: false,
      matchedCount: matched,
      expectedCount: frettedExpected.length,
      reason: `Could only confirm ${matched} of ${frettedExpected.length} fretted notes.`,
    }
  }

  return {
    verdict: 'wrong_position',
    countsAsMiss: true,
    matchedCount: matched,
    expectedCount: frettedExpected.length,
    reason: `Matched ${matched} of ${frettedExpected.length} fretted chord notes.`,
  }
}
