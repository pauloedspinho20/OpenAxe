import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { EffectDetailsDialog } from '../EffectDetailsDialog/EffectDetailsDialog'
import { useGraphStore } from '../../../state/graphStore'
import type { GraphRig } from '../../../engine/GraphRig'
import type { MixerAlignRig } from '../../../engine/mixerAlign'
import type { Block } from '../../../engine/blocks/Block'

const analyser = { fftSize: 8, getByteTimeDomainData: () => {} } as unknown as AnalyserNode

function openDialog(align: Partial<MixerAlignRig> = {}) {
  const getMixerInputAnalyser = vi.fn(() => analyser)
  const block = { kind: 'mixer', getParams: () => ({}), setParams: () => {} } as unknown as Block
  const rig = {
    getBlock: () => block,
    getBlockAnalyser: () => analyser,
    getBlockInputAnalyser: () => analyser,
    getMixerInputAnalyser,
    ...align,
  } as unknown as GraphRig
  const view = render(
    <EffectDetailsDialog open onClose={() => {}} kind="mixer" blockId="mix" rig={rig} />,
  )
  return { getMixerInputAnalyser, unmount: view.unmount }
}

const stored = () => useGraphStore.getState().blocks.find((b) => b.id === 'mix')?.params

describe('Mixer channel strips', () => {
  beforeEach(() => {
    vi.stubGlobal('requestAnimationFrame', () => 1)
    vi.stubGlobal('cancelAnimationFrame', () => {})
    useGraphStore.getState().loadGraph(
      [
        { id: 'del', kind: 'delay', row: 0, col: 1, params: {} },
        { id: 'mix', kind: 'mixer', row: 0, col: 3, params: {} },
      ],
      [
        { id: 'e1', from: { blockId: 'del', port: 0 }, to: { blockId: 'mix', port: 0 } },
        { id: 'e2', from: { blockId: 'IN', port: 0 }, to: { blockId: 'mix', port: 1 } },
      ],
      1,
      false,
    )
  })
  afterEach(() => vi.unstubAllGlobals())

  it('names each strip after its source and disables the ones with no cable', () => {
    const { getMixerInputAnalyser } = openDialog()
    const delay = within(screen.getByRole('group', { name: 'Delay' }))
    expect(delay.getByRole('slider', { name: 'Delay Volume' })).toBeEnabled()
    expect(delay.getByRole('button', { name: 'Mute, Delay' })).toBeEnabled()

    // Straight from the IN rail: numbered, but live.
    const rail = within(screen.getByRole('group', { name: 'Input 2' }))
    expect(rail.getByRole('button', { name: 'Solo, Input 2' })).toBeEnabled()

    const empty = within(screen.getByRole('group', { name: 'Input 3' }))
    expect(empty.getByRole('slider', { name: 'In 3 Level' })).toBeDisabled()
    for (const button of empty.getAllByRole('button')) expect(button).toBeDisabled()

    // Only wired inputs are metered.
    const metered = new Set((getMixerInputAnalyser.mock.calls as unknown[][]).map((c) => c[1]))
    expect(metered).toEqual(new Set([0, 1]))
  })

  it('stores mute, solo and levels as numbers', () => {
    openDialog()
    const mute = screen.getByRole('button', { name: 'Mute, Delay' })
    fireEvent.click(mute)
    expect(mute).toHaveAttribute('aria-pressed', 'true')
    fireEvent.click(screen.getByRole('button', { name: 'Solo, Input 2' }))
    fireEvent.change(screen.getByRole('slider', { name: 'Output Level' }), {
      target: { value: '0.5' },
    })
    expect(stored()).toEqual({ in0_mute: 1, in1_solo: 1, out_level: 0.5 })
    expect(screen.getByText('−6.0 dB')).toBeInTheDocument()
  })

  it('opens the MIDI menu on a fader, but not on an unwired one', () => {
    openDialog()
    fireEvent.contextMenu(screen.getByRole('slider', { name: 'In 3 Level' }))
    expect(screen.queryByRole('menu')).not.toBeInTheDocument()
    fireEvent.contextMenu(screen.getByRole('slider', { name: 'Delay Volume' }))
    expect(screen.getByRole('menu')).toBeInTheDocument()
  })

  describe('Align', () => {
    const done = {
      state: 'done' as const,
      inputs: [
        { input: 0, delayMs: 0, invert: true },
        { input: 1, delayMs: 1.22916, invert: false },
      ],
    }
    const button = () => screen.getByRole('button', { name: 'Align inputs' })

    it('sets delay and phase for the inputs it lined up, and says what it did', async () => {
      const pollMixerAlign = vi
        .fn()
        .mockResolvedValueOnce({ state: 'listening', inputs: [] })
        .mockResolvedValue(done)
      openDialog({ startMixerAlign: vi.fn().mockResolvedValue(true), pollMixerAlign })
      fireEvent.click(button())
      expect(screen.getByText(/play a few chords/)).toBeInTheDocument()
      await screen.findByText('Aligned: Delay phase inverted; Input 2 delayed 1.23 ms.')
      expect(stored()).toEqual({ in0_delay: 0, in0_invert: 1, in1_delay: 1.229, in1_invert: 0 })
    })

    it.each([
      ['silent', /Heard nothing/],
      ['no-match', /too different/],
    ] as const)('changes nothing when the answer is %s', async (state, message) => {
      openDialog({
        startMixerAlign: vi.fn().mockResolvedValue(true),
        pollMixerAlign: vi.fn().mockResolvedValue({ state, inputs: [] }),
      })
      fireEvent.click(button())
      await screen.findByText(message)
      expect(stored()).toEqual({})
    })

    it('drops the result when cancelled or closed', async () => {
      let answer = (_: typeof done) => {}
      const pollMixerAlign = vi.fn(() => new Promise<typeof done>((resolve) => (answer = resolve)))
      const { unmount } = openDialog({
        startMixerAlign: vi.fn().mockResolvedValue(true),
        pollMixerAlign,
      })
      for (const stop of [
        () => fireEvent.click(screen.getByRole('button', { name: 'Cancel aligning' })),
        unmount,
      ]) {
        pollMixerAlign.mockClear()
        fireEvent.click(button())
        await waitFor(() => expect(pollMixerAlign).toHaveBeenCalled())
        stop()
        await act(async () => answer(done))
        expect(stored()).toEqual({})
      }
    })

    it('needs two connected inputs', () => {
      useGraphStore.getState().disconnect('e2')
      openDialog()
      expect(button()).toBeDisabled()
      expect(screen.getByText('Connect two inputs to line them up.')).toBeInTheDocument()
    })
  })
})
