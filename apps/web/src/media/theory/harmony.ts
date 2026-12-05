/** Diatonic harmony and common progressions (issue #519). Pure. */
import { parseRoot, pc, spell, parseDegree } from './pitch'
import { scaleById, SCALES } from './scales'

export interface KeyChord {
  /** Roman numeral, e.g. "ii" or "vii°". */
  roman: string
  /** Display name, e.g. "Dm7". */
  name: string
  /** Root pitch class. */
  root: number
  /** Quality id as in tabs/chords QUALITIES (""/"m"/"dim"/"7"/"maj7"...). */
  quality: string
}

const ROMAN = ['I', 'II', 'III', 'IV', 'V', 'VI', 'VII']
const TRIADS: Record<string, string> = { '0,4,7': '', '0,3,7': 'm', '0,3,6': 'dim', '0,4,8': 'aug' }
const SEVENTHS: Record<string, string> = {
  '0,4,7,11': 'maj7',
  '0,3,7,10': 'm7',
  '0,4,7,10': '7',
  '0,3,6,10': 'm7♭5',
  '0,3,6,9': 'dim7',
  '0,3,7,11': 'm(maj7)',
  '0,4,8,11': 'maj7♯5',
}

/** Triads or sevenths built on each degree of a seven-note scale ('major', 'minor', modes...). */
export function diatonicChords(rootName: string, scaleId: string, sevenths = false): KeyChord[] {
  const root = parseRoot(rootName)
  const scale = scaleById(scaleId)
  if (!root || !scale || scale.degrees.length !== 7) return []
  const semis = scale.degrees.map((d) => parseDegree(d).semis)
  return semis.map((_, i) => {
    const at = (k: number) => semis[(i + k) % 7]! + (i + k >= 7 ? 12 : 0)
    const stack = (sevenths ? [0, 2, 4, 6] : [0, 2, 4]).map((k) => at(k) - at(0))
    const quality = (sevenths ? SEVENTHS : TRIADS)[stack.join(',')] ?? '?'
    const rootDeg = scale.degrees[i]!
    const base = spell(root, parseDegree(rootDeg))
    const minorish = quality.startsWith('m') || quality.startsWith('dim')
    const numeral = ROMAN[i]!
    const roman =
      (minorish ? numeral.toLowerCase() : numeral) + (quality.startsWith('dim') ? '°' : '')
    return { roman, name: `${base}${quality}`, root: pc(root.pc + semis[i]!), quality }
  })
}

export interface Progression {
  id: string
  label: string
  /** 0-based scale degrees (of the major or minor key) per bar. */
  degrees: readonly number[]
  mode: 'major' | 'minor'
  sevenths: boolean
}

export const PROGRESSIONS: readonly Progression[] = [
  { id: 'I-IV-V', label: 'I – IV – V', degrees: [0, 3, 4, 0], mode: 'major', sevenths: false },
  {
    id: 'I-V-vi-IV',
    label: 'I – V – vi – IV',
    degrees: [0, 4, 5, 3],
    mode: 'major',
    sevenths: false,
  },
  { id: 'ii-V-I', label: 'ii – V – I', degrees: [1, 4, 0, 0], mode: 'major', sevenths: true },
  {
    id: 'I-vi-IV-V',
    label: 'I – vi – IV – V (50s)',
    degrees: [0, 5, 3, 4],
    mode: 'major',
    sevenths: false,
  },
  {
    id: 'i-VI-III-VII',
    label: 'i – VI – III – VII',
    degrees: [0, 5, 2, 6],
    mode: 'minor',
    sevenths: false,
  },
  { id: 'i-iv-v', label: 'i – iv – v', degrees: [0, 3, 4, 0], mode: 'minor', sevenths: false },
  {
    id: '12-bar',
    label: '12-bar blues (dominant 7ths)',
    degrees: [0, 0, 0, 0, 3, 3, 0, 0, 4, 3, 0, 4],
    mode: 'major',
    sevenths: true,
  },
]

/** A progression's chords in a key. The 12-bar blues uses dominant 7ths throughout. */
export function progressionChords(rootName: string, p: Progression): KeyChord[] {
  const chords = diatonicChords(rootName, p.mode, p.sevenths)
  return p.degrees.map((d) => {
    const c = chords[d]!
    if (p.id !== '12-bar') return c
    const base = c.name.replace(/maj7$|m7$|7$/, '')
    return { ...c, name: `${base}7`, quality: '7' }
  })
}

/** Relative minor of a major key, or relative major of a minor key. */
export function relativeKey(rootName: string, minor: boolean): string | null {
  const root = parseRoot(rootName)
  if (!root) return null
  return spell(root, parseDegree(minor ? 'b3' : '6'))
}

/**
 * Scales rooted on the chord's root that contain every chord tone, in catalog
 * order (so the common ones come first). `intervals` are a quality's
 * semitones above the root, as in tabs/chords QUALITIES.
 */
export function scalesForChord(rootName: string, intervals: readonly number[]) {
  const root = parseRoot(rootName)
  if (!root) return []
  const tones = intervals.map((i) => pc(i))
  return SCALES.filter((s) => {
    const have = new Set(s.degrees.map((d) => pc(parseDegree(d).semis)))
    return tones.every((t) => have.has(t))
  })
}
