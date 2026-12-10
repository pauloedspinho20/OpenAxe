import { describe, expect, it, vi } from 'vitest'
import { measureRelayLatency, relayPingStateName, type RelayPingRig } from './relayPing'

describe('relay latency ping (#566)', () => {
  it('names the core states', () => {
    expect([0, 1, 2, 3, 9].map(relayPingStateName)).toEqual([
      'idle',
      'running',
      'measured',
      'failed',
      'failed',
    ])
  })

  it('polls until the ping ends', async () => {
    const pollRelayPing = vi
      .fn()
      .mockResolvedValueOnce({ state: 'running', correlation: 0 })
      .mockResolvedValueOnce({
        state: 'measured',
        latencyMs: 5.5,
        latencySamples: 264,
        correlation: 0.97,
      })
    const rig: RelayPingRig = { startRelayPing: vi.fn().mockResolvedValue(true), pollRelayPing }
    const result = await measureRelayLatency(rig, 103, 2, { intervalMs: 0 })
    expect(rig.startRelayPing).toHaveBeenCalledWith(103, 2)
    expect(result).toMatchObject({ state: 'measured', latencyMs: 5.5 })
    expect(pollRelayPing).toHaveBeenCalledTimes(2)
  })

  it('fails when the rig refuses or the ping never settles', async () => {
    const refusing: RelayPingRig = {
      startRelayPing: vi.fn().mockResolvedValue(false),
      pollRelayPing: vi.fn(),
    }
    expect((await measureRelayLatency(refusing, 1, 2)).state).toBe('failed')
    expect(refusing.pollRelayPing).not.toHaveBeenCalled()
    const stuck: RelayPingRig = {
      startRelayPing: vi.fn().mockResolvedValue(true),
      pollRelayPing: vi.fn().mockResolvedValue({ state: 'running', correlation: 0 }),
    }
    expect((await measureRelayLatency(stuck, 1, 2, { intervalMs: 1, timeoutMs: 5 })).state).toBe(
      'failed',
    )
  })
})
