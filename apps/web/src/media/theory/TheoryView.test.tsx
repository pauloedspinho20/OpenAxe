// @vitest-environment jsdom
import { fireEvent, render, screen, within } from '@testing-library/react'
import { beforeEach, describe, expect, it } from 'vitest'

import { TheoryView } from './TheoryView'

// Settings persist across mounts; every test starts from the defaults.
beforeEach(() => localStorage.clear())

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
    fireEvent.click(screen.getByRole('combobox', { name: 'Progression' }))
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
    fireEvent.click(screen.getByRole('option', { name: 'Major modes' }))
    expect(frame.getAttribute('srcdoc')).toContain('Dorian')
  })
})

describe('TheoryView keyboard instrument (issue #519)', () => {
  it('draws piano keys for scales and in the sheet when Piano is the instrument', () => {
    render(<TheoryView onStudy={() => {}} />)
    fireEvent.click(screen.getByRole('combobox', { name: 'Instrument' }))
    fireEvent.click(screen.getByRole('option', { name: 'Piano' }))
    expect(screen.getByRole('group', { name: /on piano/ })).toBeInTheDocument()
    expect(screen.queryByRole('combobox', { name: 'Tuning' })).not.toBeInTheDocument()
    fireEvent.click(screen.getByRole('radio', { name: 'Sheet' }))
    const frame = screen.getByTitle('Reference sheet preview') as HTMLIFrameElement
    expect(frame.getAttribute('srcdoc')).toContain('<rect')
    expect(screen.queryByRole('combobox', { name: 'Show on' })).not.toBeInTheDocument()
  })
})

describe('TheoryView study tools (issue #519)', () => {
  it('switches neck labels between degrees and note names', () => {
    const { container } = render(<TheoryView onStudy={() => {}} />)
    const degrees = () =>
      [...container.querySelectorAll('[data-degree]')].map((e) => e.getAttribute('data-degree'))
    expect(degrees()).toContain('b3')
    fireEvent.click(screen.getByRole('radio', { name: 'Notes' }))
    expect(degrees()).toContain('C')
    expect(degrees()).not.toContain('b3')
  })

  it('transposes the chart a semitone at a time', () => {
    render(<TheoryView onStudy={() => {}} />)
    fireEvent.click(screen.getByRole('radio', { name: 'Progressions' }))
    const chart = screen.getByRole('textbox', { name: 'Chord chart' }) as HTMLTextAreaElement
    fireEvent.change(chart, { target: { value: 'C | G7' } })
    fireEvent.click(screen.getByRole('button', { name: 'Transpose up a semitone' }))
    expect(chart.value).toBe('Db | Ab7')
    fireEvent.click(screen.getByRole('button', { name: 'Transpose down a semitone' }))
    expect(chart.value).toBe('C | G7')
  })

  it('lays one chord out in all 12 keys on the sheet', () => {
    render(<TheoryView onStudy={() => {}} />)
    fireEvent.click(screen.getByRole('radio', { name: 'Sheet' }))
    fireEvent.click(screen.getByRole('combobox', { name: 'Layout' }))
    fireEvent.click(screen.getByRole('option', { name: /all 12 keys/ }))
    const frame = screen.getByTitle('Reference sheet preview') as HTMLIFrameElement
    const doc = frame.getAttribute('srcdoc') ?? ''
    expect(doc.match(/class="cell"/g)).toHaveLength(12)
    expect(doc).toContain('in all 12 keys')
    expect(screen.queryByRole('group', { name: 'Root note' })).not.toBeInTheDocument()
  })

  it('offers inversions for a keyboard chord and names the bass', () => {
    render(<TheoryView onStudy={() => {}} />)
    fireEvent.click(screen.getByRole('combobox', { name: 'Instrument' }))
    fireEvent.click(screen.getByRole('option', { name: 'Piano' }))
    fireEvent.click(screen.getByRole('radio', { name: 'Chords' }))
    fireEvent.click(screen.getByRole('combobox', { name: 'Inversion' }))
    fireEvent.click(screen.getByRole('option', { name: '1st inversion' }))
    expect(screen.getByText(/C in the bass/)).toBeInTheDocument()
  })
})

describe('TheoryView pickers (issue #519)', () => {
  it('picks the root with toggle buttons', () => {
    render(<TheoryView onStudy={() => {}} />)
    const roots = screen.getByRole('group', { name: 'Root note' })
    expect(within(roots).getAllByRole('button')).toHaveLength(12)
    fireEvent.click(within(roots).getByRole('button', { name: 'E♭' }))
    expect(within(roots).getByRole('button', { name: 'E♭' })).toHaveAttribute(
      'aria-pressed',
      'true',
    )
    expect(screen.getByText('E♭ Minor pentatonic')).toBeInTheDocument()
  })

  it('lists scales and tunings in groups', () => {
    render(<TheoryView onStudy={() => {}} />)
    fireEvent.click(screen.getByRole('combobox', { name: 'Scale' }))
    expect(screen.getByRole('group', { name: 'Modes of melodic minor' })).toBeInTheDocument()
    fireEvent.click(screen.getByRole('option', { name: 'Phrygian dominant' }))
    fireEvent.click(screen.getByRole('combobox', { name: 'Tuning' }))
    expect(screen.getByRole('group', { name: 'Guitar · open' })).toBeInTheDocument()
  })
})

describe('TheoryView settings (issue #519)', () => {
  it('keeps the root, mode and typed chart after leaving the view', () => {
    const first = render(<TheoryView onStudy={() => {}} />)
    fireEvent.click(screen.getByRole('button', { name: 'E♭' }))
    fireEvent.click(screen.getByRole('radio', { name: 'Progressions' }) as HTMLElement)
    fireEvent.change(screen.getByRole('textbox', { name: 'Chord chart' }), {
      target: { value: 'C | F | G7 | C' },
    })
    first.unmount()

    render(<TheoryView onStudy={() => {}} />)
    expect(screen.getByRole('radio', { name: 'Progressions' })).toBeChecked()
    expect(screen.getByRole('textbox', { name: 'Chord chart' })).toHaveValue('C | F | G7 | C')
    expect(screen.getByRole('button', { name: 'E♭' })).toHaveAttribute('aria-pressed', 'true')
  })

  it('ignores stored values that no longer exist', () => {
    localStorage.setItem('openaxe:theory', JSON.stringify({ scale: 'gone', mode: 42 }))
    render(<TheoryView onStudy={() => {}} />)
    expect(screen.getByRole('radio', { name: 'Scales' })).toBeChecked()
    expect(screen.getByRole('combobox', { name: 'Scale' })).toHaveTextContent('Minor pentatonic')
  })
})

describe('TheoryView chord namer (issue #522)', () => {
  it('names the chord from clicked frets, one note per string', () => {
    render(<TheoryView onStudy={() => {}} />)
    const namer = screen.getByRole('status', { name: 'Chord namer' })
    expect(namer).toHaveTextContent('Click frets to name a chord.')
    // Open A minor: A (string 5 open), E (4/2), A (3/2), C (2/1), E (1 open).
    for (const [s, f] of [
      [5, 0],
      [4, 2],
      [3, 2],
      [2, 1],
      [1, 0],
    ] as const)
      fireEvent.click(screen.getByRole('gridcell', { name: new RegExp(`^String ${s} fret ${f} `) }))
    expect(namer).toHaveTextContent('Am')
    // Clicking another fret on the same string replaces the note there (C → C♯: A major).
    fireEvent.click(screen.getByRole('gridcell', { name: /^String 2 fret 2 / }))
    expect(within(namer).getByText('A')).toBeInTheDocument()
    fireEvent.click(within(namer).getByRole('button', { name: 'Clear' }))
    expect(namer).toHaveTextContent('Click frets to name a chord.')
  })
})

describe('TheoryView jam over this (issue #522)', () => {
  it('turns the scale into a backing chart in the same key', () => {
    render(<TheoryView onStudy={() => {}} />)
    fireEvent.click(screen.getByRole('button', { name: 'Jam over this' }))
    expect(screen.getByRole('radio', { name: 'Progressions' })).toBeChecked()
    // A minor pentatonic → minor blues in A.
    expect(
      (screen.getByRole('textbox', { name: 'Chord chart' }) as HTMLTextAreaElement).value,
    ).toMatch(/^Am/)
  })
})

describe('TheoryView arpeggios (issue #522)', () => {
  it('shows the chord tones across the neck in Arpeggio view', () => {
    render(<TheoryView onStudy={() => {}} />)
    fireEvent.click(screen.getByRole('radio', { name: 'Chords' }) as HTMLElement)
    const shapeMarks = document.querySelectorAll('[data-degree]').length
    fireEvent.click(screen.getByRole('radio', { name: 'Arpeggio' }) as HTMLElement)
    const marks = [...document.querySelectorAll('[data-degree]')].map((m) => m.textContent)
    expect(marks.length).toBeGreaterThan(shapeMarks * 3)
    expect(new Set(marks)).toEqual(new Set(['R', '♭3', '5', '♭7']))
    expect(screen.getByRole('button', { name: 'Play' })).toBeEnabled()
  })
})

describe('TheoryView scale finder (issue #522)', () => {
  it('lists scales with the clicked notes and opens one', () => {
    render(<TheoryView onStudy={() => {}} />)
    for (const [s, f] of [
      [5, 0],
      [4, 2],
      [3, 2],
    ] as const)
      fireEvent.click(screen.getByRole('gridcell', { name: new RegExp(`^String ${s} fret ${f} `) }))
    const fits = screen.getByRole('group', { name: 'Scales with these notes' })
    const first = within(fits).getAllByRole('button')[0]!
    expect(first).toHaveTextContent(/^A /)
    fireEvent.click(within(fits).getByRole('button', { name: 'A Major pentatonic' }))
    expect(screen.getByRole('combobox', { name: 'Scale' })).toHaveTextContent('Major pentatonic')
    expect(screen.getByRole('button', { name: 'A' })).toHaveAttribute('aria-pressed', 'true')
  })
})

describe('TheoryView ear training (issue #522)', () => {
  it('asks, takes an answer and keeps score', () => {
    render(<TheoryView onStudy={() => {}} />)
    fireEvent.click(screen.getByRole('radio', { name: 'Ear' }) as HTMLElement)
    const ear = screen.getByRole('region', { name: 'Ear training' })
    fireEvent.click(within(ear).getByRole('button', { name: 'Start' }))
    const answers = within(ear).getByRole('group', { name: 'Answers' })
    expect(within(answers).getAllByRole('button')).toHaveLength(12)
    fireEvent.click(within(answers).getByRole('button', { name: 'P5' }))
    expect(within(ear).getByRole('status')).toHaveTextContent(/Right|Not quite/)
    expect(within(ear).getByLabelText('Score')).toHaveTextContent(/^[01] \/ 1$/)
    expect(within(ear).getByRole('button', { name: 'Next' })).toBeInTheDocument()
  })
})

describe('TheoryView circle mode (issue #522)', () => {
  const openCircle = () => {
    render(<TheoryView onStudy={() => {}} />)
    fireEvent.click(screen.getByRole('radio', { name: 'Circle' }))
    return screen.getByRole('radiogroup', { name: 'Circle of fifths' })
  }

  it('chooses a key by clicking it and lists its chords and neighbours', () => {
    const circle = openCircle()
    fireEvent.click(within(circle).getByRole('radio', { name: /^E♭ major/ }))
    expect(screen.getByText('3 flats · relative Cm')).toBeInTheDocument()
    const chords = screen.getByRole('group', { name: 'Chords in this key' })
    expect(
      within(chords)
        .getAllByRole('button')
        .map((b) => b.textContent),
    ).toEqual(['I · E♭', 'ii · Fm', 'iii · Gm', 'IV · A♭', 'V · B♭', 'vi · Cm', 'vii° · Ddim'])
    expect(within(circle).getByRole('radio', { name: 'A♭ major, IV in E♭ major' })).toBeTruthy()
  })

  it('moves to a related key and around the circle with the arrows', () => {
    const circle = openCircle()
    fireEvent.click(within(circle).getByRole('radio', { name: /^C major/ }))
    fireEvent.click(screen.getByRole('button', { name: 'Relative minor: Am' }))
    expect(within(circle).getByRole('radio', { name: /^A minor/ })).toHaveAttribute(
      'aria-checked',
      'true',
    )
    fireEvent.keyDown(within(circle).getByRole('radio', { name: /^A minor/ }), {
      key: 'ArrowRight',
    })
    expect(within(circle).getByRole('radio', { name: /^E minor/ })).toHaveAttribute(
      'aria-checked',
      'true',
    )
  })
})

describe('TheoryView toolbar and controls sidebar (issue #522)', () => {
  it('holds the library toggle, modes and note names in the toolbar and shared selects in the controls sidebar', () => {
    let toggled = 0
    render(<TheoryView onStudy={() => {}} libraryOpen onToggleLibrary={() => toggled++} />)
    const bar = screen.getByRole('toolbar', { name: 'Theory toolbar' })
    fireEvent.click(within(bar).getByRole('button', { name: 'Hide library' }))
    expect(toggled).toBe(1)
    expect(within(bar).getByRole('radiogroup', { name: 'Theory mode' })).toBeTruthy()
    const names = within(bar).getByRole('radiogroup', { name: 'Note names' })
    expect(within(names).getByRole('radio', { name: /By key/ })).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Copy link' })).toBeTruthy()
    const sidebar = screen.getByRole('complementary', { name: 'Theory controls' })
    expect(within(sidebar).getByRole('combobox', { name: 'Instrument' })).toBeTruthy()
    expect(within(sidebar).getByRole('combobox', { name: 'Tuning' })).toBeTruthy()
    expect(within(sidebar).getByRole('combobox', { name: 'Frets shown' })).toBeTruthy()
  })

  it('shows and hides the controls sidebar, and remembers it', () => {
    render(<TheoryView onStudy={() => {}} />)
    expect(screen.getByRole('complementary', { name: 'Theory controls' })).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Hide theory controls' }))
    expect(screen.queryByRole('complementary', { name: 'Theory controls' })).toBeNull()
    expect(JSON.parse(localStorage.getItem('openaxe:theory')!).controlsOpen).toBe(false)
    fireEvent.click(screen.getByRole('button', { name: 'Show theory controls' }))
    expect(screen.getByRole('combobox', { name: 'Scale' })).toBeTruthy()
  })

  it('has no controls toggle in Ear, which has no settings', () => {
    render(<TheoryView onStudy={() => {}} />)
    fireEvent.click(screen.getByRole('radio', { name: 'Ear' }))
    expect(screen.queryByRole('button', { name: /theory controls/ })).toBeNull()
  })
})
