// @vitest-environment jsdom
import { fireEvent, render, screen } from '@testing-library/react'
import { describe, expect, it } from 'vitest'

import { TheoryView } from './TheoryView'

const openBacking = () => {
  render(<TheoryView onStudy={() => {}} />)
  fireEvent.click(screen.getByRole('radio', { name: 'Progressions' }) as HTMLElement)
}

describe('TheoryView progressions mode (issue #519)', () => {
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

describe('TheoryView sheet mode (issue #519)', () => {
  it('previews a reference page with print and download', () => {
    render(<TheoryView onStudy={() => {}} />)
    fireEvent.click(screen.getByRole('radio', { name: 'Sheet' }))
    const frame = screen.getByTitle('Reference sheet preview') as HTMLIFrameElement
    expect(frame.getAttribute('srcdoc')).toContain('maj7')
    expect(screen.getByRole('button', { name: 'Print' })).toBeEnabled()
    expect(screen.getByRole('button', { name: 'Download' })).toBeEnabled()
    fireEvent.click(screen.getByRole('combobox', { name: 'Family' }))
    fireEvent.click(screen.getByRole('option', { name: /seven modes/ }))
    expect(frame.getAttribute('srcdoc')).toContain('Dorian')
  })
})

describe('TheoryView keyboard instrument (issue #519)', () => {
  it('draws piano keys for scales and in the sheet when Piano is the instrument', () => {
    render(<TheoryView onStudy={() => {}} />)
    fireEvent.click(screen.getByRole('combobox', { name: 'Instrument' }))
    fireEvent.click(screen.getByRole('option', { name: 'Piano' }))
    expect(screen.getByRole('img', { name: /on piano/ })).toBeInTheDocument()
    expect(screen.queryByRole('combobox', { name: 'Tuning' })).not.toBeInTheDocument()
    fireEvent.click(screen.getByRole('radio', { name: 'Sheet' }))
    const frame = screen.getByTitle('Reference sheet preview') as HTMLIFrameElement
    expect(frame.getAttribute('srcdoc')).toContain('<rect')
    expect(screen.queryByRole('combobox', { name: 'Show on' })).not.toBeInTheDocument()
  })
})
