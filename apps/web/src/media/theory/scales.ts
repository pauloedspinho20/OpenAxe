/** Scale catalog and spelling (issue #519). Pure. */
import { parseDegree, parseRoot, pc, ROOT_NAMES, spell, type Degree, type Root } from './pitch'

export interface ScaleDef {
  id: string
  label: string
  /** Degree labels from the root, e.g. ['1', '2', 'b3', ...]. */
  degrees: readonly string[]
  /** Short use hint shown in the UI. */
  hint?: string
  /** Family it is listed under (`SCALE_GROUPS`). */
  group: ScaleGroupId
}

export type ScaleGroupId =
  | 'modes'
  | 'minor'
  | 'pentatonic'
  | 'melodic-modes'
  | 'harmonic-modes'
  | 'bebop'
  | 'symmetric'
  | 'world'

export const SCALE_GROUPS: readonly { id: ScaleGroupId; label: string }[] = [
  { id: 'modes', label: 'Major modes' },
  { id: 'minor', label: 'Minor scales' },
  { id: 'pentatonic', label: 'Pentatonic and blues' },
  { id: 'melodic-modes', label: 'Modes of melodic minor' },
  { id: 'harmonic-modes', label: 'Modes of harmonic minor' },
  { id: 'bebop', label: 'Bebop' },
  { id: 'symmetric', label: 'Symmetric' },
  { id: 'world', label: 'World and exotic' },
]

const S = (
  group: ScaleGroupId,
  id: string,
  label: string,
  degrees: string,
  hint?: string,
): ScaleDef => ({ id, label, degrees: degrees.split(' '), group, ...(hint ? { hint } : {}) })

/** In order of how often they are studied, within each group. */
export const SCALES: readonly ScaleDef[] = [
  S(
    'modes',
    'major',
    'Major (Ionian)',
    '1 2 3 4 5 6 7',
    'Bright; the reference for every other scale',
  ),
  S('modes', 'dorian', 'Dorian', '1 2 b3 4 5 6 b7', 'Minor with a bright 6: funk, rock, Santana'),
  S('modes', 'phrygian', 'Phrygian', '1 b2 b3 4 5 b6 b7', 'Dark minor with a ♭2: metal, flamenco'),
  S('modes', 'lydian', 'Lydian', '1 2 3 #4 5 6 7', 'Major with a ♯4: dreamy, film scores'),
  S(
    'modes',
    'mixolydian',
    'Mixolydian',
    '1 2 3 4 5 6 b7',
    'Major with a ♭7: blues-rock, over dominant chords',
  ),
  S('modes', 'minor', 'Natural minor (Aeolian)', '1 2 b3 4 5 b6 b7', 'The minor key'),
  S('modes', 'locrian', 'Locrian', '1 b2 b3 4 b5 b6 b7', 'Over m7♭5 chords'),
  S(
    'minor',
    'harmonic-minor',
    'Harmonic minor',
    '1 2 b3 4 5 b6 7',
    'Minor with a leading tone: classical, neo-classical',
  ),
  S('minor', 'melodic-minor', 'Melodic minor', '1 2 b3 4 5 6 7', 'Jazz minor; over m(maj7)'),
  S(
    'pentatonic',
    'major-pentatonic',
    'Major pentatonic',
    '1 2 3 5 6',
    'Country, pop and major-key solos',
  ),
  S(
    'pentatonic',
    'minor-pentatonic',
    'Minor pentatonic',
    '1 b3 4 5 b7',
    'The rock and blues workhorse',
  ),
  S('pentatonic', 'blues', 'Blues', '1 b3 4 b5 5 b7', 'Minor pentatonic plus the ♭5 blue note'),
  S(
    'pentatonic',
    'major-blues',
    'Major blues',
    '1 2 b3 3 5 6',
    'Major pentatonic plus the ♭3 blue note',
  ),
  S(
    'pentatonic',
    'dominant-pentatonic',
    'Dominant pentatonic',
    '1 2 3 5 b7',
    'Over dominant 7th chords',
  ),
  S('pentatonic', 'suspended-pentatonic', 'Suspended pentatonic (Egyptian)', '1 2 4 5 b7'),
  S('melodic-modes', 'dorian-b2', 'Dorian ♭2 (Phrygian ♮6)', '1 b2 b3 4 5 6 b7'),
  S('melodic-modes', 'lydian-augmented', 'Lydian augmented', '1 2 3 #4 #5 6 7', 'Over maj7♯5'),
  S(
    'melodic-modes',
    'lydian-dominant',
    'Lydian dominant',
    '1 2 3 #4 5 6 b7',
    'Over 7♯11 and tritone subs',
  ),
  S('melodic-modes', 'mixolydian-b6', 'Mixolydian ♭6', '1 2 3 4 5 b6 b7'),
  S('melodic-modes', 'locrian-2', 'Locrian ♮2 (half-diminished)', '1 2 b3 4 b5 b6 b7', 'Over m7♭5'),
  S(
    'melodic-modes',
    'altered',
    'Altered (super Locrian)',
    '1 b2 b3 b4 b5 b6 b7',
    'Over altered dominants: 7♯9, 7♭9, 7♯5',
  ),
  S('harmonic-modes', 'locrian-6', 'Locrian ♮6', '1 b2 b3 4 b5 6 b7'),
  S('harmonic-modes', 'ionian-augmented', 'Ionian ♯5', '1 2 3 4 #5 6 7'),
  S('harmonic-modes', 'ukrainian-dorian', 'Dorian ♯4 (Ukrainian)', '1 2 b3 #4 5 6 b7'),
  S(
    'harmonic-modes',
    'phrygian-dominant',
    'Phrygian dominant',
    '1 b2 3 4 5 b6 b7',
    'V of harmonic minor: metal, flamenco, klezmer',
  ),
  S('harmonic-modes', 'lydian-sharp2', 'Lydian ♯2', '1 #2 3 #4 5 6 7'),
  S('harmonic-modes', 'ultralocrian', 'Ultralocrian', '1 b2 b3 b4 b5 b6 bb7'),
  S(
    'bebop',
    'bebop-dominant',
    'Bebop dominant',
    '1 2 3 4 5 6 b7 7',
    'Mixolydian with a passing major 7',
  ),
  S('bebop', 'bebop-major', 'Bebop major', '1 2 3 4 5 #5 6 7'),
  S('bebop', 'bebop-dorian', 'Bebop dorian', '1 2 b3 3 4 5 6 b7'),
  S('bebop', 'bebop-melodic-minor', 'Bebop melodic minor', '1 2 b3 4 5 #5 6 7'),
  S('symmetric', 'whole-tone', 'Whole tone', '1 2 3 #4 #5 b7', 'Over 7♯5 chords'),
  S('symmetric', 'dim-wh', 'Diminished (whole-half)', '1 2 b3 4 b5 b6 6 7', 'Over dim7 chords'),
  S('symmetric', 'dim-hw', 'Diminished (half-whole)', '1 b2 b3 3 #4 5 6 b7', 'Over 7♭9 chords'),
  S('symmetric', 'augmented', 'Augmented', '1 #2 3 5 #5 7'),
  S('world', 'hungarian-minor', 'Hungarian minor', '1 2 b3 #4 5 b6 7'),
  S('world', 'double-harmonic', 'Double harmonic (Byzantine)', '1 b2 3 4 5 b6 7'),
  S('world', 'neapolitan-minor', 'Neapolitan minor', '1 b2 b3 4 5 b6 7'),
  S('world', 'neapolitan-major', 'Neapolitan major', '1 b2 b3 4 5 6 7'),
  S('world', 'persian', 'Persian', '1 b2 3 4 b5 b6 7'),
  S('world', 'enigmatic', 'Enigmatic', '1 b2 3 #4 #5 #6 7'),
  S('world', 'prometheus', 'Prometheus', '1 2 3 #4 6 b7'),
  S('world', 'hirajoshi', 'Hirajoshi', '1 2 b3 5 b6'),
  S('world', 'in-sen', 'In-sen', '1 b2 4 5 b7'),
  S('world', 'iwato', 'Iwato', '1 b2 4 b5 b7'),
  S('world', 'kumoi', 'Kumoi', '1 2 b3 5 6'),
]

/** The catalog by group, in `SCALE_GROUPS` order. */
export const SCALES_BY_GROUP = SCALE_GROUPS.map((g) => ({
  ...g,
  scales: SCALES.filter((s) => s.group === g.id),
}))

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

/**
 * Scale finder (issue #522): every root and scale whose notes include all of
 * `pcs`, smallest scales first (a pentatonic says more than a bebop scale),
 * then in catalog order. A root in `pcs` (the first note picked, when given)
 * ranks first, since that is usually the tonal centre the player means.
 */
export function scalesContaining(
  pcs: readonly number[],
  prefer?: number,
): { root: string; scale: ScaleDef }[] {
  const want = [...new Set(pcs.map(pc))]
  if (want.length < 2) return []
  const hits: { root: string; scale: ScaleDef; rank: number }[] = []
  SCALES.forEach((scale, order) => {
    const semis = scale.degrees.map((d) => parseDegree(d).semis)
    for (let r = 0; r < 12; r++) {
      const has = new Set(semis.map((x) => (r + x) % 12))
      if (!want.every((p) => has.has(p))) continue
      const rootBonus = r === prefer ? 0 : want.includes(r) ? 1 : 2
      hits.push({
        root: ROOT_NAMES[r]!,
        scale,
        rank: (rootBonus * 20 + semis.length) * 1000 + order,
      })
    }
  })
  return hits.sort((a, b) => a.rank - b.rank).map(({ root, scale }) => ({ root, scale }))
}
