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

  it('renders every Synth control in signal-flow sections with hardware switches for 2-state params', () => {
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

    // Semantic section headings of the console:
    for (const heading of [
      'Note Source',
      'Voice',
      'Osc 1',
      'Osc 2',
      'Osc 3',
      'Noise & Input',
      'Filter',
      'Contours',
      'Modulation',
      'Output',
    ]) {
      expect(screen.getByRole('heading', { name: heading })).toBeTruthy()
    }

    // 15 config selects render as comboboxes, and Osc 3 Keys (off/on) as a switch:
    expect(screen.getAllByRole('combobox')).toHaveLength(15)
    fireEvent.click(screen.getByRole('switch', { name: 'Osc 3 Keys' }))
    expect(setParam).toHaveBeenLastCalledWith('osc3KeyTrack', 'off')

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
