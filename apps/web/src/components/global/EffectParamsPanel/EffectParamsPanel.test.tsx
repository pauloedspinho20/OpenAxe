// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest'
import { act, fireEvent, render, screen, within } from '@testing-library/react'
import { EffectParamsPanel } from './EffectParamsPanel'
import { useGraphStore } from '@/state/graphStore'
import { useMidiStore } from '@/state/midiStore'
import type { PresetBlock } from '@/presets/types'

function fakeBlock(): PresetBlock {
  return {
    kind: 'chorus',
    getParams: () => ({}),
    setParams: () => {},
  }
}

function fakeMixerBlock(): PresetBlock {
  return {
    kind: 'mixer',
    getParams: () => ({}),
    setParams: () => {},
  }
}

describe('EffectParamsPanel MIDI-learn highlight', () => {
  afterEach(() => {
    useMidiStore.setState({ learning: null })
  })

  it('tints only the knob armed for MIDI learn with the accent base', () => {
    useGraphStore.setState({
      blocks: [{ id: 'b1', kind: 'chorus', row: 0, col: 0, params: {} }],
      edges: [],
    })
    render(<EffectParamsPanel blockId="b1" block={fakeBlock()} />)

    // Nothing armed - every knob keeps its default grey base.
    expect(screen.getByRole('slider', { name: 'Mix' }).getAttribute('class')).not.toMatch(
      /highlighted/,
    )

    act(() => {
      useMidiStore.setState({
        learning: {
          actionKey: 'param:b1:mix',
          action: { kind: 'param', blockId: 'b1', paramKey: 'mix' },
        },
      })
    })

    expect(screen.getByRole('slider', { name: 'Mix' }).getAttribute('class')).toMatch(/highlighted/)
    expect(screen.getByRole('slider', { name: 'Rate' }).getAttribute('class')).not.toMatch(
      /highlighted/,
    )
  })
})

describe('EffectParamsPanel mixer labels', () => {
  afterEach(() => {
    useGraphStore.setState({ blocks: [], edges: [] })
  })

  it('labels connected inputs by their source block and disables unconnected ones', () => {
    useGraphStore.setState({
      blocks: [
        { id: 'mix', kind: 'mixer', row: 0, col: 3, params: {} },
        { id: 'del', kind: 'delay', row: 0, col: 1, params: {} },
      ],
      edges: [{ id: 'e1', from: { blockId: 'del', port: 0 }, to: { blockId: 'mix', port: 0 } }],
    })
    render(<EffectParamsPanel blockId="mix" block={fakeMixerBlock()} />)

    // The group is named after the source, so its knobs need only say what they do.
    const delay = within(screen.getByRole('group', { name: 'Delay' }))
    const delayLevel = delay.getByRole('slider', { name: 'Volume' })
    const delayPan = delay.getByRole('slider', { name: 'Pan' })
    expect(delayLevel).toHaveAttribute('aria-disabled', 'false')
    expect(delayPan).toHaveAttribute('aria-disabled', 'false')

    // Input 3 (index 2) has no cable - numbered title, knobs are disabled.
    const input3 = within(screen.getByRole('group', { name: 'Input 3' }))
    const level3 = input3.getByRole('slider', { name: 'Volume' })
    const pan3 = input3.getByRole('slider', { name: 'Pan' })
    expect(level3).toHaveAttribute('aria-disabled', 'true')
    expect(pan3).toHaveAttribute('aria-disabled', 'true')
  })

  it('has an output knob after the channels, usable with nothing connected', () => {
    useGraphStore.setState({
      blocks: [{ id: 'mix', kind: 'mixer', row: 0, col: 3, params: {} }],
      edges: [],
    })
    render(<EffectParamsPanel blockId="mix" block={fakeMixerBlock()} />)
    const output = screen.getAllByRole('group').at(-1)!
    expect(output).toHaveAccessibleName('Output')
    const knob = within(output).getByRole('slider', { name: 'Volume' })
    expect(knob).toHaveAttribute('aria-disabled', 'false')
    fireEvent.keyDown(knob, { key: 'ArrowDown' })
    expect(useGraphStore.getState().blocks[0]?.params.out_level).toBeLessThan(1)
  })

  it('leaves the phase switches to the details dialog', () => {
    useGraphStore.setState({
      blocks: [{ id: 'mix', kind: 'mixer', row: 0, col: 3, params: {} }],
      edges: [],
    })
    render(<EffectParamsPanel blockId="mix" block={fakeMixerBlock()} />)
    expect(screen.queryByRole('button')).not.toBeInTheDocument()
  })
})

describe('EffectParamsPanel dialog-only controls', () => {
  it('shows an amp’s Match in its details, not on the main panel', () => {
    useGraphStore.setState({
      blocks: [{ id: 'a1', kind: 'amp', row: 0, col: 0, params: {} }],
      edges: [],
    })
    const block: PresetBlock = { kind: 'amp', getParams: () => ({}), setParams: () => {} }
    const match = { name: 'Match the loudness of captures' }
    const { rerender } = render(<EffectParamsPanel blockId="a1" block={block} />)
    expect(screen.queryByRole('button', match)).not.toBeInTheDocument()
    rerender(<EffectParamsPanel blockId="a1" block={block} inDetails />)
    expect(screen.getByRole('button', match)).toBeInTheDocument()
  })
})
