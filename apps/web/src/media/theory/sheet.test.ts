import { describe, expect, it } from 'vitest'

import { buildSheet, SHEET_FAMILIES, sheetFileName, sheetHtml } from './sheet'

const STD = [64, 59, 55, 50, 45, 40]
const base = {
  root: 'A',
  tunings: STD,
  capo: 0,
  tuningLabel: 'E A D G B E',
  display: 'guitar' as const,
}

describe('reference sheet', () => {
  it('builds every family for every root without gaps', () => {
    for (const f of SHEET_FAMILIES) {
      for (const root of ['C', 'F♯', 'B♭']) {
        const s = buildSheet({ ...base, root, familyId: f.id })
        expect(s?.cells.length).toBe(f.members.length)
        for (const c of s!.cells) expect(c.notes.length).toBeGreaterThan(0)
      }
    }
  })

  it('spells chord and scale tones', () => {
    const chords = buildSheet({ ...base, familyId: 'sevenths' })!
    expect(chords.cells[0]).toMatchObject({ name: 'Amaj7', notes: 'A C♯ E G♯' })
    expect(chords.cells[0]!.svg).toContain('<svg')
    const scales = buildSheet({ ...base, familyId: 'modes' })!
    expect(scales.cells[0]!.notes).toBe('A B C♯ D E F♯ G♯')
  })

  it('renders a standalone, escaped HTML page', () => {
    const s = buildSheet({ ...base, root: 'B♭', familyId: 'pentatonic' })!
    const html = sheetHtml(s)
    expect(html.startsWith('<!doctype html>')).toBe(true)
    expect(html).toContain('B♭ Major pentatonic')
    expect(sheetFileName(s)).toMatch(/\.html$/)
  })

  it('draws scales on a neck or on piano keys', () => {
    const neck = buildSheet({ ...base, familyId: 'pentatonic' })!
    expect(neck.cells[0]!.svg).toContain('<svg')
    expect(neck.subtitle).toContain('E A D G B E')
    const keys = buildSheet({ ...base, familyId: 'pentatonic', display: 'piano' })!
    expect(keys.cells[0]!.svg).toContain('<rect')
    expect(keys.subtitle).toContain('Piano')
    const chordKeys = buildSheet({ ...base, familyId: 'triads', display: 'piano' })!
    expect(chordKeys.cells.every((c) => c.svg.includes('<rect'))).toBe(true)
  })

  it('rejects unknown families', () => {
    expect(buildSheet({ ...base, familyId: 'nope' })).toBeNull()
  })
})
