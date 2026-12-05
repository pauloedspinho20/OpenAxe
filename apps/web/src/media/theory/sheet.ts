/**
 * Reference sheet (issue #519): every chord or scale of one family, for one
 * key, laid out on a single page that can be viewed, printed or downloaded.
 * The page is a self-contained HTML string (inline CSS and SVG) so the same
 * markup serves the on-screen preview, the print dialog and the saved file.
 * Pure.
 */
import { QUALITIES, voicings } from '../tabs/chords'
import { parseDegree, parseRoot, pc, spell } from './pitch'
import { formulaSteps, scaleById, scaleNotes } from './scales'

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
    members: ['maj7', '7', 'm7', 'm7♭5', 'dim7', '7sus4', '6', 'm6'],
  },
  {
    id: 'extended',
    kind: 'chords',
    label: 'Chords: extensions',
    members: ['add9', '9', 'maj9', 'm9', '7♯9', '13'],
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
    id: 'symmetric',
    kind: 'scales',
    label: 'Scales: symmetric',
    members: ['whole-tone', 'dim-wh', 'dim-hw'],
  },
]

export const familyById = (id: string) => SHEET_FAMILIES.find((f) => f.id === id)

const INTERVAL_DEGREE = ['1', 'b2', '2', 'b3', '3', '4', 'b5', '5', '#5', '6', 'b7', '7']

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
}

export function buildSheet(o: SheetOptions): Sheet | null {
  const family = familyById(o.familyId)
  const root = parseRoot(o.root)
  if (!family || !root) return null
  const cells: SheetCell[] = []
  if (family.kind === 'chords') {
    for (const id of family.members) {
      const q = QUALITIES.find((x) => x.id === id)
      if (!q) continue
      const frets = voicings(o.tunings, pc(root.pc - o.capo), id)[0]?.frets
      cells.push({
        name: `${o.root}${id}`,
        notes: q.intervals.map((i) => spell(root, parseDegree(INTERVAL_DEGREE[i % 12]!))).join(' '),
        detail: q.intervals.map((i) => INTERVAL_DEGREE[i % 12]).join(' '),
        svg: frets ? chordSvg(frets) : '',
      })
    }
  } else {
    for (const id of family.members) {
      const s = scaleById(id)
      if (!s) continue
      cells.push({
        name: `${o.root} ${s.label}`,
        notes: scaleNotes(o.root, s)
          .map((n) => n.name)
          .join(' '),
        detail: `${s.degrees.join(' ')} · ${formulaSteps(s)}`,
        svg: '',
      })
    }
  }
  if (!cells.length) return null
  const bits = family.kind === 'chords' ? [o.tuningLabel] : []
  if (family.kind === 'chords' && o.capo > 0) bits.push(`capo ${o.capo}`)
  return {
    title: `${o.root} · ${family.label.replace(/^\w+: /, '')}`,
    subtitle: [family.kind === 'chords' ? 'Chords' : 'Scales', ...bits].join(' · '),
    cells,
  }
}

const CSS = `
*{box-sizing:border-box}
body{margin:0;padding:24px;font:14px/1.4 system-ui,sans-serif;color:#111;background:#fff}
h1{margin:0;font-size:24px}
p.sub{margin:2px 0 16px;color:#555}
.grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(190px,1fr));gap:10px}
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
