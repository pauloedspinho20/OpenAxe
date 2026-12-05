/**
 * Reference sheet (issue #519): every chord or scale of one family, for one
 * key, laid out on a single page that can be viewed, printed or downloaded.
 * The page is a self-contained HTML string (inline CSS and SVG) so the same
 * markup serves the on-screen preview, the print dialog and the saved file.
 * Pure.
 */
import { QUALITIES, voicings } from '../tabs/chords'
import { openPitches } from '../tabs/fretboard'
import { chordToneLabels, chordToneNames } from './chordTones'
import { parseRoot, pc, ROOT_NAMES } from './pitch'
import { formulaSteps, scaleById, scaleNotes, SCALES } from './scales'

export interface SheetFamily {
  id: string
  kind: 'chords' | 'scales'
  label: string
  /** Quality ids or scale ids. */
  members: readonly string[]
}

export const SHEET_FAMILIES: readonly SheetFamily[] = [
  {
    id: 'triads',
    kind: 'chords',
    label: 'Chords: triads and suspensions',
    members: ['', 'm', 'dim', 'aug', 'sus2', 'sus4', '5'],
  },
  {
    id: 'sevenths',
    kind: 'chords',
    label: 'Chords: seventh chords',
    members: ['maj7', '7', 'm7', 'm7♭5', 'dim7', 'mMaj7', '7sus4', '6', 'm6'],
  },
  {
    id: 'extended',
    kind: 'chords',
    label: 'Chords: extensions',
    members: ['add9', '6/9', '9', 'maj9', 'm9', 'm11', '13', 'maj7♯11'],
  },
  {
    id: 'altered',
    kind: 'chords',
    label: 'Chords: altered dominants',
    members: ['7♭9', '7♯9', '7♭5', '7♯5'],
  },
  { id: 'all-chords', kind: 'chords', label: 'Chords: all', members: QUALITIES.map((q) => q.id) },
  {
    id: 'modes',
    kind: 'scales',
    label: 'Scales: the seven modes',
    members: ['major', 'dorian', 'phrygian', 'lydian', 'mixolydian', 'minor', 'locrian'],
  },
  {
    id: 'pentatonic',
    kind: 'scales',
    label: 'Scales: pentatonic and blues',
    members: ['major-pentatonic', 'minor-pentatonic', 'blues'],
  },
  {
    id: 'minors',
    kind: 'scales',
    label: 'Scales: the minor family',
    members: ['minor', 'harmonic-minor', 'melodic-minor', 'dorian', 'phrygian'],
  },
  {
    id: 'all-scales',
    kind: 'scales',
    label: 'Scales: all scales',
    members: SCALES.map((x) => x.id),
  },
  {
    id: 'symmetric',
    kind: 'scales',
    label: 'Scales: symmetric',
    members: ['whole-tone', 'dim-wh', 'dim-hw'],
  },
]

export const familyById = (id: string) => SHEET_FAMILIES.find((f) => f.id === id)

/** Keys in circle-of-fifths order, the usual order for an all-keys sheet. */
const SHEET_ROOTS = [0, 7, 2, 9, 4, 11, 6, 1, 8, 3, 10, 5].map((p) => ROOT_NAMES[p]!)

const esc = (s: string) =>
  s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')

/** A chord box as inline SVG: frets lowest string first, -1 muted. */
export function chordSvg(frets: readonly number[]): string {
  const played = frets.filter((f) => f > 0)
  const top = played.length && Math.max(...played) > 4 ? Math.min(...played) : 1
  const W = 56
  const H = 64
  const n = frets.length
  const x = (i: number) => 13 + (i * (W - 19)) / (n - 1)
  const y = (f: number) => 14 + (f - top + 0.5) * 11
  const p: string[] = []
  p.push(
    top === 1
      ? `<line x1="${x(0)}" x2="${x(n - 1)}" y1="14" y2="14" stroke-width="3"/>`
      : `<text x="1" y="22" font-size="8" stroke="none" fill="#111">${top}</text>`,
  )
  for (let i = 0; i < 5; i++)
    p.push(`<line x1="${x(0)}" x2="${x(n - 1)}" y1="${14 + i * 11}" y2="${14 + i * 11}"/>`)
  for (let i = 0; i < n; i++) p.push(`<line x1="${x(i)}" x2="${x(i)}" y1="14" y2="58"/>`)
  frets.forEach((f, i) => {
    if (f < 0)
      p.push(
        `<text x="${x(i)}" y="10" text-anchor="middle" font-size="8" stroke="none" fill="#111">×</text>`,
      )
    else if (f === 0) p.push(`<circle cx="${x(i)}" cy="7" r="2.5" fill="none"/>`)
    else p.push(`<circle cx="${x(i)}" cy="${y(f)}" r="3.6" fill="#111"/>`)
  })
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${H}" width="84" height="${(84 * H) / W}" stroke="#111" stroke-width="0.8" fill="none">${p.join('')}</svg>`
}

const FRET_SPAN = 12
const WHITE = [0, 2, 4, 5, 7, 9, 11]
const BLACK_AT: Record<number, number> = { 1: 0, 3: 1, 6: 3, 8: 4, 10: 5 }

/**
 * A neck diagram of pitch classes: `tones` maps pitch class to degree label,
 * the root is drawn filled. `tunings` highest string first, capo folded in.
 */
export function neckSvg(tunings: readonly number[], tones: ReadonlySet<number>, rootPc: number) {
  const open = openPitches(tunings) // index 1 = lowest string
  const strings = open.length - 1
  const x0 = 16
  const fw = 17
  const W = x0 + FRET_SPAN * fw + 6
  const gap = 10
  const H = 10 + (strings - 1) * gap + 16
  const row = (s: number) => 6 + (strings - s) * gap // lowest string at the bottom
  const p: string[] = []
  for (let s = 1; s <= strings; s++)
    p.push(`<line x1="${x0}" x2="${x0 + FRET_SPAN * fw}" y1="${row(s)}" y2="${row(s)}"/>`)
  for (let f = 0; f <= FRET_SPAN; f++)
    p.push(
      `<line x1="${x0 + f * fw}" x2="${x0 + f * fw}" y1="${row(strings)}" y2="${row(1)}" stroke-width="${f === 0 ? 2.4 : 0.8}"/>`,
    )
  for (const f of [3, 5, 7, 9, 12])
    p.push(
      `<text x="${x0 + (f - 0.5) * fw}" y="${H - 3}" text-anchor="middle" font-size="7" stroke="none" fill="#777">${f}</text>`,
    )
  for (let s = 1; s <= strings; s++)
    for (let f = 0; f <= FRET_SPAN; f++) {
      const pitch = pc(open[s]! + f)
      if (!tones.has(pitch)) continue
      const cx = f === 0 ? x0 - 7 : x0 + (f - 0.5) * fw
      p.push(
        pitch === rootPc
          ? `<circle cx="${cx}" cy="${row(s)}" r="4" fill="#111"/>`
          : `<circle cx="${cx}" cy="${row(s)}" r="3.2" fill="#fff"/>`,
      )
    }
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${H}" width="${W * 1.15}" height="${H * 1.15}" stroke="#111" stroke-width="0.8" fill="none">${p.join('')}</svg>`
}

/** Two octaves of piano keys from C with the given pitch classes marked. */
export function keysSvg(tones: ReadonlySet<number>, rootPc: number) {
  const kw = 12
  const octaves = 2
  const W = WHITE.length * octaves * kw + 2
  const H = 46
  const p: string[] = []
  const dot = (cx: number, cy: number, pitch: number, onBlack: boolean) => {
    if (!tones.has(pitch)) return
    const r = pitch === rootPc ? 3.8 : 2.8
    const fill = onBlack ? '#fff' : pitch === rootPc ? '#111' : '#888'
    p.push(`<circle cx="${cx}" cy="${cy}" r="${r}" fill="${fill}" stroke="none"/>`)
  }
  for (let o = 0; o < octaves; o++)
    WHITE.forEach((_w, i) =>
      p.push(
        `<rect x="${1 + (o * 7 + i) * kw}" y="1" width="${kw}" height="${H - 2}" fill="#fff"/>`,
      ),
    )
  for (let o = 0; o < octaves; o++)
    for (const after of Object.values(BLACK_AT))
      p.push(
        `<rect x="${1 + (o * 7 + after + 1) * kw - 3.5}" y="1" width="7" height="${H * 0.6}" fill="#222"/>`,
      )
  for (let o = 0; o < octaves; o++) {
    WHITE.forEach((w, i) => dot(1 + (o * 7 + i + 0.5) * kw, H - 7, w, false))
    for (const [semi, after] of Object.entries(BLACK_AT))
      dot(1 + (o * 7 + after + 1) * kw, H * 0.6 - 7, Number(semi), true)
  }
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${H}" width="${W * 1.3}" height="${H * 1.3}" stroke="#111" stroke-width="0.8" fill="none">${p.join('')}</svg>`
}

export interface SheetCell {
  name: string
  notes: string
  detail: string
  svg: string
}

export interface Sheet {
  title: string
  subtitle: string
  cells: SheetCell[]
}

export interface SheetOptions {
  familyId: string
  /** Root name as in `ROOT_NAMES`, e.g. "B♭". */
  root: string
  /** Sounding tunings, highest string first (capo folded in by `capo`). */
  tunings: readonly number[]
  capo: number
  tuningLabel: string
  /** Which instrument to draw. */
  display: 'guitar' | 'piano'
  /** One member (quality or scale id) in all 12 keys instead of the whole family in `root`. */
  member?: string | undefined
}

type Instrument = Pick<SheetOptions, 'tunings' | 'capo' | 'display'>

function chordCell(rootName: string, id: string, o: Instrument): SheetCell | null {
  const q = QUALITIES.find((x) => x.id === id)
  const root = parseRoot(rootName)
  if (!q || !root) return null
  // `tunings` are sounding (capo folded in); fingerings are written from the capo.
  const frets = voicings(
    o.tunings.map((p) => p - o.capo),
    pc(root.pc - o.capo),
    id,
  )[0]?.frets
  return {
    name: `${rootName}${id}`,
    notes: chordToneNames(rootName, q.intervals).join(' '),
    detail: chordToneLabels(q.intervals).join(' '),
    svg:
      o.display === 'piano'
        ? keysSvg(new Set(q.intervals.map((i) => pc(root.pc + i))), root.pc)
        : frets
          ? chordSvg(frets)
          : '',
  }
}

function scaleCell(rootName: string, id: string, o: Instrument): SheetCell | null {
  const s = scaleById(id)
  const root = parseRoot(rootName)
  if (!s || !root) return null
  const notes = scaleNotes(rootName, s)
  const tones = new Set(notes.map((n) => n.pc))
  return {
    name: `${rootName} ${s.label}`,
    notes: notes.map((n) => n.name).join(' '),
    detail: `${s.degrees.join(' ')} · ${formulaSteps(s)}`,
    svg: o.display === 'piano' ? keysSvg(tones, root.pc) : neckSvg(o.tunings, tones, root.pc),
  }
}

/** Display name of a family member (a chord quality or a scale). */
export function memberLabel(kind: SheetFamily['kind'], id: string): string {
  if (kind === 'chords') return QUALITIES.find((q) => q.id === id)?.label ?? id
  return scaleById(id)?.label ?? id
}

export function buildSheet(o: SheetOptions): Sheet | null {
  const family = familyById(o.familyId)
  if (!family || !parseRoot(o.root)) return null
  const cell = family.kind === 'chords' ? chordCell : scaleCell
  const allKeys = o.member !== undefined && family.members.includes(o.member)
  const cells = (
    allKeys
      ? SHEET_ROOTS.map((r) => cell(r, o.member!, o))
      : family.members.map((id) => cell(o.root, id, o))
  ).filter((c): c is SheetCell => c !== null)
  if (!cells.length) return null
  const bits = o.display === 'guitar' ? [o.tuningLabel] : ['Piano']
  if (o.display === 'guitar' && o.capo > 0) bits.push(`capo ${o.capo}`)
  const what = allKeys
    ? `${memberLabel(family.kind, o.member!)} in all 12 keys`
    : `${o.root} · ${family.label.replace(/^\w+: /, '')}`
  return {
    title: what,
    subtitle: [family.kind === 'chords' ? 'Chords' : 'Scales', ...bits].join(' · '),
    cells,
  }
}

const CSS = `
*{box-sizing:border-box}
body{margin:0;padding:24px;font:14px/1.4 system-ui,sans-serif;color:#111;background:#fff}
h1{margin:0;font-size:24px}
p.sub{margin:2px 0 16px;color:#555}
.grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(260px,1fr));gap:10px}
.cell{border:1px solid #bbb;border-radius:6px;padding:8px 10px;break-inside:avoid;display:flex;flex-direction:column;gap:3px}
.cell h2{margin:0;font-size:15px}
.cell .notes{font-weight:600;letter-spacing:.02em}
.cell .detail{font-size:11px;color:#555}
@media print{body{padding:0}@page{margin:12mm}}
`

/** The whole sheet as a standalone HTML document. */
export function sheetHtml(sheet: Sheet): string {
  const cells = sheet.cells
    .map(
      (c) =>
        `<section class="cell"><h2>${esc(c.name)}</h2>${c.svg}<div class="notes">${esc(c.notes)}</div><div class="detail">${esc(c.detail)}</div></section>`,
    )
    .join('')
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>${esc(sheet.title)}</title><style>${CSS}</style></head><body><h1>${esc(sheet.title)}</h1><p class="sub">${esc(sheet.subtitle)}</p><div class="grid">${cells}</div></body></html>`
}

export const sheetFileName = (sheet: Sheet) =>
  `${sheet.title
    .replace(/[^\w♭♯ ·-]+/g, '')
    .replace(/\s+/g, ' ')
    .trim()}.html`
