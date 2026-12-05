/** Scale catalog and spelling (issue #519). Pure. */
import { parseDegree, parseRoot, pc, spell, type Degree, type Root } from './pitch'

export interface ScaleDef {
  id: string
  label: string
  /** Degree labels from the root, e.g. ['1', '2', 'b3', ...]. */
  degrees: readonly string[]
  /** Short use hint shown in the UI. */
  hint?: string
}

export const SCALES: readonly ScaleDef[] = [
  { id: 'major', label: 'Major (Ionian)', degrees: ['1', '2', '3', '4', '5', '6', '7'] },
  {
    id: 'minor',
    label: 'Natural minor (Aeolian)',
    degrees: ['1', '2', 'b3', '4', '5', 'b6', 'b7'],
  },
  { id: 'harmonic-minor', label: 'Harmonic minor', degrees: ['1', '2', 'b3', '4', '5', 'b6', '7'] },
  { id: 'melodic-minor', label: 'Melodic minor', degrees: ['1', '2', 'b3', '4', '5', '6', '7'] },
  { id: 'major-pentatonic', label: 'Major pentatonic', degrees: ['1', '2', '3', '5', '6'] },
  { id: 'minor-pentatonic', label: 'Minor pentatonic', degrees: ['1', 'b3', '4', '5', 'b7'] },
  { id: 'blues', label: 'Blues', degrees: ['1', 'b3', '4', 'b5', '5', 'b7'] },
  { id: 'dorian', label: 'Dorian', degrees: ['1', '2', 'b3', '4', '5', '6', 'b7'] },
  { id: 'phrygian', label: 'Phrygian', degrees: ['1', 'b2', 'b3', '4', '5', 'b6', 'b7'] },
  { id: 'lydian', label: 'Lydian', degrees: ['1', '2', '3', '#4', '5', '6', '7'] },
  { id: 'mixolydian', label: 'Mixolydian', degrees: ['1', '2', '3', '4', '5', '6', 'b7'] },
  { id: 'locrian', label: 'Locrian', degrees: ['1', 'b2', 'b3', '4', 'b5', 'b6', 'b7'] },
  { id: 'whole-tone', label: 'Whole tone', degrees: ['1', '2', '3', '#4', '#5', 'b7'] },
  {
    id: 'dim-wh',
    label: 'Diminished (whole-half)',
    degrees: ['1', '2', 'b3', '4', 'b5', 'b6', '6', '7'],
  },
  {
    id: 'dim-hw',
    label: 'Diminished (half-whole)',
    degrees: ['1', 'b2', 'b3', '3', '#4', '5', '6', 'b7'],
  },
]

export const scaleById = (id: string): ScaleDef | undefined => SCALES.find((s) => s.id === id)

export interface ScaleNote {
  /** Spelled name, e.g. "B♭". */
  name: string
  pc: number
  degree: Degree
}

export function scaleNotes(rootName: string, scale: ScaleDef): ScaleNote[] {
  const root = parseRoot(rootName)
  if (!root) return []
  return scale.degrees.map((label) => {
    const degree = parseDegree(label)
    return { name: spell(root, degree), pc: pc(root.pc + degree.semis), degree }
  })
}

/** Interval pattern as steps, e.g. "W W H W W W H" (W = whole, H = half, 3 = minor third). */
export function formulaSteps(scale: ScaleDef): string {
  const semis = scale.degrees.map((d) => parseDegree(d).semis)
  semis.push(12)
  return semis
    .slice(1)
    .map((s, i) => {
      const step = s - semis[i]!
      return step === 1 ? 'H' : step === 2 ? 'W' : String(step)
    })
    .join(' ')
}

export type { Root }
