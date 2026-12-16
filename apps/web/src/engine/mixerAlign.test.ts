import { describe, expect, it, vi } from 'vitest'
import { measureMixerAlign, mixerAlignStatus } from './mixerAlign'

describe('mixerAlign', () => {
  it('decodes four values per input and leaves out the ones not aligned', () => {
    const values = [1, 0, 1, 0.9, 0, 0, 0, 0.1, 1, 2.5, 0, 1, 0, 0, 0, 0]
    expect(mixerAlignStatus(3, values)).toEqual({
      state: 'done',
      inputs: [
        { input: 0, delayMs: 0, invert: true },
        { input: 2, delayMs: 2.5, invert: false },
      ],
    })
    expect([0, 1, 2, 3, 4, 5, 9].map((s) => mixerAlignStatus(s, []).state)).toEqual([
      'idle',
      'listening',
      'measuring',
      'done',
      'silent',
      'no-match',
      'idle',
    ])
  })

  it('polls to the end, and gives up when refused or stuck', async () => {
    const onState = vi.fn()
    const pollMixerAlign = vi
      .fn()
      .mockResolvedValueOnce({ state: 'listening', inputs: [] })
      .mockResolvedValueOnce({ state: 'measuring', inputs: [] })
      .mockResolvedValue({ state: 'no-match', inputs: [] })
    const rig = { startMixerAlign: vi.fn().mockResolvedValue(true), pollMixerAlign }
    expect((await measureMixerAlign(rig, 'm', { onState, intervalMs: 1 })).state).toBe('no-match')
    expect(onState.mock.calls).toEqual([['listening'], ['measuring']])

    const refusing = { startMixerAlign: vi.fn().mockResolvedValue(false), pollMixerAlign: vi.fn() }
    expect((await measureMixerAlign(refusing, 'm')).state).toBe('idle')
    expect(refusing.pollMixerAlign).not.toHaveBeenCalled()

    const stuck = {
      startMixerAlign: vi.fn().mockResolvedValue(true),
      pollMixerAlign: vi.fn().mockResolvedValue({ state: 'listening', inputs: [] }),
    }
    const result = await measureMixerAlign(stuck, 'm', { intervalMs: 1, timeoutMs: 5 })
    expect(result.state).toBe('idle') // not 'silent': nobody knows whether it heard anything
  })
})
