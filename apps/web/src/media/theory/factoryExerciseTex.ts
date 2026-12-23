import type { FactoryTheoryExerciseSpec } from './factoryExercises'
import { scaleExerciseTex } from './generate'
import { pitchSet, positionBoxes } from './neck'
import { parseRoot } from './pitch'
import { scaleById, scaleNotes } from './scales'
import { FRETS, GUITARS } from './theoryShared'

/** Build the AlphaTex score for a factory scale exercise on standard 6-string guitar. */
export function buildFactoryExerciseTex(spec: FactoryTheoryExerciseSpec): string {
  const guitar = GUITARS[0]!
  const scale = scaleById(spec.scaleId)
  const root = parseRoot(spec.root)
  if (!scale || !root) {
    throw new Error(`Invalid factory theory exercise spec: ${spec.id}`)
  }
  const notes = scaleNotes(spec.root, scale)
  const set = pitchSet(
    root.pc,
    notes.map((n) => ({ pc: n.pc, label: n.degree.label })),
  )
  const perString = scale.degrees.length <= 6 ? 2 : 3
  const boxes = positionBoxes(guitar.tunings, set, perString, FRETS)
  return scaleExerciseTex({
    title: spec.name,
    artist: spec.artist,
    tempo: spec.tempo,
    tunings: guitar.tunings,
    capo: 0,
    program: guitar.program,
    boxes,
    boxLabels: boxes.map((_, i) => `Position ${i + 1}`),
    rhythm: spec.rhythm,
    direction: spec.direction,
    pattern: spec.pattern,
  })
}
