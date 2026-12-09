// @vitest-environment jsdom
import { render, screen } from '@testing-library/react'
import { describe, expect, it } from 'vitest'

import { FretNeck } from './FretboardPanel'

const E_STANDARD = [64, 59, 55, 50, 45, 40]

describe('FretNeck fret window and left-handed (issue #522)', () => {
  it('draws only the frets in the window, inlays included', () => {
    const { container } = render(
      <FretNeck tunings={E_STANDARD} capo={0} frets={17} fromFret={5} fit />,
    )
    const row = screen.getAllByRole('row')[0]!
    const cells = row.querySelectorAll('[role=gridcell]')
    expect(cells).toHaveLength(13)
    expect(cells[0]!.getAttribute('aria-label')).toMatch(/fret 5 /)
    expect(cells[12]!.getAttribute('aria-label')).toMatch(/fret 17 /)
    const inlays = [...container.querySelectorAll('[data-inlay-fret]')].map((e) =>
      Number(e.getAttribute('data-inlay-fret')),
    )
    expect(inlays).toEqual([5, 7, 9, 12, 15, 17])
    // Fret 5 sits in the first column of the window.
    expect((container.querySelector('[data-inlay-fret="5"]') as HTMLElement).style.gridColumn).toBe(
      '1',
    )
  })

  it('mirrors the grid for a left-handed neck', () => {
    render(<FretNeck tunings={E_STANDARD} capo={0} frets={12} leftHanded />)
    expect(screen.getByRole('grid', { name: 'Fretboard grid' }).getAttribute('dir')).toBe('rtl')
  })

  it('is unchanged by default', () => {
    render(<FretNeck tunings={E_STANDARD} capo={0} frets={12} />)
    expect(screen.getAllByRole('row')[0]!.querySelectorAll('[role=gridcell]')).toHaveLength(13)
    expect(screen.getByRole('grid', { name: 'Fretboard grid' }).getAttribute('dir')).toBeNull()
  })
})
