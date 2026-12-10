// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { useGraphStore } from '../../../state/graphStore'
import type { RelayPingRig } from '../../../engine/relayPing'
import { RelayHardwareControls } from './RelayHardwareControls'

describe('RelayHardwareControls (#566)', () => {
  beforeEach(() => {
    useGraphStore.setState({
      edges: [],
      blocks: [
        { id: 's', kind: 'send', row: 0, col: 1, params: { relayLink: 1, relayHardware: 103 } },
        {
          id: 'r',
          kind: 'return',
          row: 0,
          col: 4,
          params: { relayLink: 0, relayIndex: 1, relayHardware: 3, relayMuted: 1 },
        },
        { id: 'bus', kind: 'return', row: 1, col: 4, params: { relayLink: 1, relayIndex: 2 } },
      ],
    })
  })

  const params = (id: string) => useGraphStore.getState().blocks.find((b) => b.id === id)!.params

  it('starts muted and unmutes on request', () => {
    render(<RelayHardwareControls blockId="r" rig={null} />)
    expect(screen.getByText(/Muted: an outboard loop can feed back/)).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Unmute' }))
    expect(params('r').relayMuted).toBe(0)
  })

  it('measures the round trip from the hardware Send and keeps it on the block', async () => {
    const rig: RelayPingRig = {
      startRelayPing: vi.fn().mockResolvedValue(true),
      pollRelayPing: vi.fn().mockResolvedValue({
        state: 'measured',
        latencyMs: 6.123,
        latencySamples: 294,
        correlation: 0.9,
      }),
    }
    render(<RelayHardwareControls blockId="r" rig={rig} />)
    fireEvent.click(screen.getByRole('button', { name: 'Measure latency' }))
    await waitFor(() => expect(screen.getByText('Round trip: 6.12 ms')).toBeInTheDocument())
    expect(rig.startRelayPing).toHaveBeenCalledWith(103, 3)
    expect(params('r').relayLatencyMs).toBe(6.12)
  })

  it('aligns dry paths once a round trip is measured, and follows a new measurement', async () => {
    render(<RelayHardwareControls blockId="r" rig={null} />)
    const align = screen.getByRole('button', { name: 'Align dry' })
    expect(align).toBeDisabled()
    useGraphStore.getState().setBlockParams('r', { relayLatencyMs: 5.25 })
    await waitFor(() => expect(screen.getByRole('button', { name: 'Align dry' })).toBeEnabled())
    fireEvent.click(screen.getByRole('button', { name: 'Align dry' }))
    expect(params('r').relayCompensationMs).toBe(5.25)
    expect(screen.getByText(/delayed 5.25 ms to line up/)).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Align dry' }))
    expect(params('r').relayCompensationMs).toBe(0)
  })

  it('says so when no echo comes back', async () => {
    const rig: RelayPingRig = {
      startRelayPing: vi.fn().mockResolvedValue(true),
      pollRelayPing: vi.fn().mockResolvedValue({ state: 'failed', correlation: 0.05 }),
    }
    render(<RelayHardwareControls blockId="r" rig={rig} />)
    fireEvent.click(screen.getByRole('button', { name: 'Measure latency' }))
    await waitFor(() => expect(screen.getByText(/No echo came back/)).toBeInTheDocument())
  })

  it('renders nothing for a Send or a Return reading a bus', () => {
    const { container: send } = render(<RelayHardwareControls blockId="s" rig={null} />)
    expect(send).toBeEmptyDOMElement()
    const { container: bus } = render(<RelayHardwareControls blockId="bus" rig={null} />)
    expect(bus).toBeEmptyDOMElement()
  })
})
