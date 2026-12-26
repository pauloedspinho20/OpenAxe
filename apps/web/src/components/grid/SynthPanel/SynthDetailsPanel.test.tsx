// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { defaultBlockParams } from '../../../blockPresets'
import { getParamSchema } from '../../../effects/paramSchema'
import { SynthDetailsPanel } from './SynthDetailsPanel'

describe('SynthDetailsPanel (#596)', () => {
  afterEach(() => {
    cleanup()
  })

  it('renders every Synth control organized across signal-flow sections with hardware switches for 2-state params', () => {
    const schema = getParamSchema('synth')
    const values = defaultBlockParams('synth')
    const setParam = vi.fn()

    render(
      <SynthDetailsPanel
        open
        blockId="synth-1"
        block={null}
        rig={null}
        label="Synth"
        schema={schema}
        values={values}
        setParam={setParam}
        learningKey={undefined}
        onOpenMidiMenu={() => () => {}}
        onOpenKnobMidiMenu={() => {}}
      />,
    )

    // Semantic section headings across the 3-tier signal-flow console:
    for (const heading of [
      'Pitch Tracking',
      'Play',
      'Oscillators',
      'Mixer',
      'Filter',
      'Contours',
      'Modulation',
      'Output',
    ]) {
      expect(screen.getByRole('heading', { name: heading })).toBeTruthy()
    }

    // All 16 config selects render as accessible comboboxes:
    expect(screen.getAllByRole('combobox')).toHaveLength(16)

    // 28 continuous/multi-detent knobs render as sliders, and the 3 binary
    // switches (Release, To Pitch, To Filter) render as rocker switches:
    expect(screen.getAllByRole('slider')).toHaveLength(28)
    const releaseSwitch = screen.getByRole('switch', { name: 'Release' })
    const toPitchSwitch = screen.getByRole('switch', { name: 'To Pitch' })
    const toFilterSwitch = screen.getByRole('switch', { name: 'To Filter' })
    expect(releaseSwitch.getAttribute('aria-checked')).toBe('true')
    expect(toPitchSwitch.getAttribute('aria-checked')).toBe('false')
    expect(toFilterSwitch.getAttribute('aria-checked')).toBe('false')

    fireEvent.click(toFilterSwitch)
    expect(setParam).toHaveBeenCalledWith('mod_filter', 1)
  })
})
