// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { defaultBlockParams } from '../../../blockPresets'
import { getParamSchema } from '../../../effects/paramSchema'
import { PolySynthDetailsPanel } from './PolySynthDetailsPanel'

afterEach(cleanup)

describe('PolySynthDetailsPanel', () => {
  it('has a control for every P-Synth setting, and switches waves on their own', () => {
    const setParam = vi.fn()
    render(
      <PolySynthDetailsPanel
        open
        blockId="p1"
        block={null}
        rig={null}
        label="P-Synth"
        schema={getParamSchema('poly-synth')}
        values={{ ...defaultBlockParams('poly-synth'), oscAShape: 'saw-pulse' }}
        setParam={setParam}
        learningKey={undefined}
        onOpenMidiMenu={() => () => {}}
        onOpenKnobMidiMenu={() => {}}
      />,
    )
    // 31 params as knobs. The 17 settings: 8 selects, 7 switches, 2 wave groups.
    expect(screen.getAllByRole('slider')).toHaveLength(31)
    expect(screen.getAllByRole('combobox')).toHaveLength(8)
    expect(screen.getAllByRole('switch')).toHaveLength(7)
    expect(screen.getAllByRole('group', { name: /^Osc [AB] Wave$/ })).toHaveLength(2)

    const pressed = (name: string) =>
      screen.getAllByRole('button', { name }).map((b) => b.getAttribute('aria-pressed'))
    expect(pressed('Saw')).toEqual(['true', 'true'])
    expect(pressed('Pulse')).toEqual(['true', 'false'])
    fireEvent.click(screen.getAllByRole('button', { name: 'Saw' })[0]!)
    expect(setParam).toHaveBeenLastCalledWith('oscAShape', 'pulse')
    fireEvent.click(screen.getByRole('switch', { name: 'Unison' }))
    expect(setParam).toHaveBeenLastCalledWith('unison', 'on')
  })
})
