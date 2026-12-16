/** Diatonic harmony and common progressions (issue #519). Pure. */
import { parseRoot, pc, spell, parseDegree, ROOT_NAMES } from './pitch'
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
    // "maj7" starts with "m" too: only minor and diminished chords take a lower-case numeral.
    const minorish =
      (quality.startsWith('m') && !quality.startsWith('maj')) || quality.startsWith('dim')
    const numeral = ROMAN[i]!
    const roman =
      (minorish ? numeral.toLowerCase() : numeral) +
      (quality === 'm7♭5' ? 'ø' : quality.startsWith('dim') ? '°' : '')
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
  /** Per-bar chord quality overriding the diatonic one (blues, borrowed V7...). */
  qualities?: readonly string[]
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
    qualities: Array(12).fill('7'),
  },
  {
    id: 'quick-blues',
    label: '12-bar blues (quick change)',
    degrees: [0, 3, 0, 0, 3, 3, 0, 0, 4, 3, 0, 4],
    mode: 'major',
    sevenths: true,
    qualities: Array(12).fill('7'),
  },
  {
    id: 'jazz-blues',
    label: 'Jazz blues',
    degrees: [0, 3, 0, 0, 3, 3, 0, 5, 1, 4, 0, 4],
    mode: 'major',
    sevenths: true,
    qualities: ['7', '7', '7', '7', '7', '7', '7', '7', 'm7', '7', '7', '7'],
  },
  {
    id: 'minor-blues',
    label: 'Minor blues',
    degrees: [0, 0, 0, 0, 3, 3, 0, 0, 5, 4, 0, 4],
    mode: 'minor',
    sevenths: true,
    qualities: ['m7', 'm7', 'm7', 'm7', 'm7', 'm7', 'm7', 'm7', '7', '7', 'm7', '7'],
  },
  {
    id: 'ii-V-i',
    label: 'ii – V – i (minor)',
    degrees: [1, 4, 0, 0],
    mode: 'minor',
    sevenths: true,
    qualities: ['m7♭5', '7', 'm7', 'm7'],
  },
  {
    id: 'I-vi-ii-V',
    label: 'I – vi – ii – V (turnaround)',
    degrees: [0, 5, 1, 4],
    mode: 'major',
    sevenths: true,
  },
  {
    id: 'andalusian',
    label: 'Andalusian cadence (i – VII – VI – V)',
    degrees: [0, 6, 5, 4],
    mode: 'minor',
    sevenths: false,
    qualities: ['m', '', '', ''],
  },
  {
    id: 'canon',
    label: 'Canon (I – V – vi – iii – IV – I – IV – V)',
    degrees: [0, 4, 5, 2, 3, 0, 3, 4],
    mode: 'major',
    sevenths: false,
  },
  {
    id: 'aeolian-rock',
    label: 'i – ♭VII – ♭VI – ♭VII',
    degrees: [0, 6, 5, 6],
    mode: 'minor',
    sevenths: false,
  },
]

/** A progression's chords in a key, with any per-bar quality overrides applied. */
export function progressionChords(rootName: string, p: Progression): KeyChord[] {
  const chords = diatonicChords(rootName, p.mode, p.sevenths)
  return p.degrees.map((d, i) => {
    const c = chords[d]!
    const q = p.qualities?.[i]
    if (q === undefined || q === c.quality) return c
    const base = c.name.slice(0, c.name.length - c.quality.length)
    const numeral = ROMAN[d]!
    const minorish = q.startsWith('m') && !q.startsWith('maj')
    const roman =
      (minorish || q.startsWith('dim') ? numeral.toLowerCase() : numeral) +
      (q === 'm7♭5' ? 'ø' : q.startsWith('dim') ? '°' : '') +
      (q.includes('7') ? '7' : '')
    return { ...c, name: `${base}${q}`, quality: q, roman }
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

/**
 * "Jam over this" (issue #522): a backing progression and groove that suit a
 * scale, so Scales can hand off to Progressions in one click.
 */
export function jamFor(
  scaleId: string,
  minor: boolean,
): { progression: string; style: 'rock' | 'ballad' | 'blues' | 'swing' | 'bossa' } {
  if (scaleId === 'blues' || scaleId === 'major-pentatonic' || scaleId === 'mixolydian')
    return { progression: '12-bar', style: 'blues' }
  if (scaleId === 'minor-pentatonic') return { progression: 'minor-blues', style: 'blues' }
  if (scaleId === 'dorian') return { progression: 'i-iv-v', style: 'rock' }
  if (scaleId === 'harmonic-minor' || scaleId === 'phrygian-dominant')
    return { progression: 'andalusian', style: 'ballad' }
  if (scaleId.startsWith('bebop'))
    return { progression: minor ? 'ii-V-i' : 'ii-V-I', style: 'swing' }
  if (minor) return { progression: 'aeolian-rock', style: 'rock' }
  return { progression: 'I-V-vi-IV', style: 'rock' }
}

/**
 * Chords to click when building a chart (issue #522): the key's diatonic
 * chords, then a few common outside ones (borrowed ♭VII and iv, the V of V in
 * major; the harmonic-minor V7 and the Dorian IV in minor).
 */
export function paletteChords(rootName: string, minor: boolean, sevenths: boolean): KeyChord[] {
  const root = parseRoot(rootName)
  if (!root) return []
  const diatonic = diatonicChords(rootName, minor ? 'minor' : 'major', sevenths)
  const extra = (degree: string, quality: string, roman: string): KeyChord => {
    const base = spell(root, parseDegree(degree))
    return {
      roman,
      name: `${base}${quality}`,
      root: pc(root.pc + parseDegree(degree).semis),
      quality,
    }
  }
  const extras = minor
    ? [extra('5', '7', 'V7'), extra('4', sevenths ? '7' : '', sevenths ? 'IV7' : 'IV')]
    : [
        extra('b7', sevenths ? '7' : '', sevenths ? '♭VII7' : '♭VII'),
        extra('4', sevenths ? 'm7' : 'm', sevenths ? 'iv7' : 'iv'),
        extra('2', '7', 'V7/V'),
      ]
  // Theoretical keys (D♭ minor) spell double flats, which a chart can't hold.
  return [...diatonic, ...extras].map((c) =>
    /^[A-G](𝄫|𝄪|♭♭|♯♯|bb|##)/u.test(c.name) ? { ...c, name: ROOT_NAMES[c.root]! + c.quality } : c,
  )
}
