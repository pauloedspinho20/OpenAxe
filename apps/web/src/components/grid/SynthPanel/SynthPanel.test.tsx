// @vitest-environment jsdom
import { act, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { SYNTH_TRACKING_POLL_MS, SynthPanel } from './SynthPanel'

describe('SynthPanel tracking readout (#595)', () => {
  beforeEach(() => vi.useFakeTimers())
  afterEach(() => vi.useRealTimers())

  it('shows the tracked note while open and stops polling when closed', async () => {
    const getSynthTracking = vi.fn().mockResolvedValue({ hz: 110, confidence: 0.93, gate: true })
    const rig = { getSynthTracking }
    const { rerender } = render(<SynthPanel active blockId="s1" rig={rig} />)
    await act(async () => {})
    expect(screen.getByLabelText('Tracked note').textContent).toBe('A2')
    expect(screen.getByText('93%')).toBeTruthy()
    await act(async () => {
      await vi.advanceTimersByTimeAsync(SYNTH_TRACKING_POLL_MS * 3)
    })
    const polled = getSynthTracking.mock.calls.length
    expect(polled).toBeGreaterThan(1)

    rerender(<SynthPanel active={false} blockId="s1" rig={rig} />)
    await act(async () => {
      await vi.advanceTimersByTimeAsync(SYNTH_TRACKING_POLL_MS * 10)
    })
    expect(getSynthTracking.mock.calls.length).toBe(polled)
  })

  it('shows dashes when nothing is tracked', async () => {
    const rig = {
      getSynthTracking: vi.fn().mockResolvedValue({ hz: 0, confidence: 0, gate: false }),
    }
    render(<SynthPanel active blockId="s1" rig={rig} />)
    await act(async () => {})
    expect(screen.getByLabelText('Tracked note').textContent).toBe('—')
    expect(screen.queryByText('0%')).toBeNull()
  })
})
