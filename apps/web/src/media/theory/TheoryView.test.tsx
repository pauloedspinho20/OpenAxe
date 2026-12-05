// @vitest-environment jsdom
import { fireEvent, render, screen } from '@testing-library/react'
import { describe, expect, it } from 'vitest'

import { TheoryView } from './TheoryView'

const openBacking = () => {
  render(<TheoryView onStudy={() => {}} />)
  fireEvent.click(screen.getByRole('radio', { name: 'Backing' }) as HTMLElement)
}

describe('TheoryView backing mode (issue #519)', () => {
  it('shows the chart as bars and enables generation', () => {
    openBacking()
    const chart = screen.getByRole('textbox', { name: 'Chord chart' })
    fireEvent.change(chart, { target: { value: 'C | Am | F | G7' } })
    expect(screen.getByRole('list', { name: 'Bars' }).children).toHaveLength(4)
    expect(screen.getByRole('button', { name: 'Generate backing track' })).toBeEnabled()
  })

  it('reports unknown chords and disables generation for an empty chart', () => {
    openBacking()
    const chart = screen.getByRole('textbox', { name: 'Chord chart' })
    fireEvent.change(chart, { target: { value: 'C | Hm7' } })
    expect(screen.getByRole('list', { name: 'Chart problems' })).toBeInTheDocument()
    fireEvent.change(chart, { target: { value: '' } })
    expect(screen.getByRole('button', { name: 'Generate backing track' })).toBeDisabled()
  })

  it('loads a progression into the chart', () => {
    openBacking()
    fireEvent.click(screen.getByRole('combobox', { name: 'Load progression' }))
    fireEvent.click(screen.getAllByRole('option')[1]!)
    expect(screen.getByRole('list', { name: 'Bars' }).children.length).toBeGreaterThan(0)
  })
})
