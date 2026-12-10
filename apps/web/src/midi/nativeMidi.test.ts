// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { openNativeMidi } from './nativeMidi'
import type { OpenAxeMidiInputs, OpenAxeMidiPoll } from '../native/openaxe'

/** A stand-in for the desktop shell's MIDI bridge methods. */
function fakeBridge() {
  const state = {
    available: true,
    inputs: [{ id: 'Keys', name: 'Keys' }],
    version: 1,
    queue: [] as OpenAxeMidiPoll['events'],
  }
  const bridge = {
    midiInputs: vi.fn(async (): Promise<OpenAxeMidiInputs> => ({
      ok: true,
      available: state.available,
      backend: state.available ? 'core' : '',
      inputs: state.inputs.map((i) => ({ ...i })),
      version: state.version,
      selected: null,
    })),
    midiSelectInput: vi.fn(async () => ({ ok: true })),
    midiPoll: vi.fn(async (): Promise<OpenAxeMidiPoll> => {
      const events = state.queue
      state.queue = []
      return { ok: true, version: state.version, events, dropped: 0 }
    }),
  }
  return { state, bridge }
}

describe('openNativeMidi', () => {
  beforeEach(() => {
    vi.useFakeTimers()
  })
  afterEach(() => {
    vi.useRealTimers()
  })

  it('lists the shell ports as inputs and delivers polled messages to the bound one', async () => {
    const { state, bridge } = fakeBridge()
    const session = await openNativeMidi(bridge, 10)
    const inputs = [...session.access.inputs.values()]
    expect(inputs.map((i) => i.id)).toEqual(['Keys'])

    const received: Array<{ data: number[]; timeStamp: number }> = []
    inputs[0]!.onmidimessage = (e) =>
      received.push({ data: [...(e.data ?? [])], timeStamp: e.timeStamp })
    state.queue.push({ input: 'Keys', bytes: [0x90, 60, 100], ageMs: 4 })
    state.queue.push({ input: 'Gone', bytes: [0x90, 61, 100], ageMs: 1 }) // unknown port: ignored
    const before = performance.now()
    await vi.advanceTimersByTimeAsync(10)

    expect(received).toHaveLength(1)
    expect(received[0]!.data).toEqual([0x90, 60, 100])
    // Stamped with its arrival time, not the poll's.
    expect(received[0]!.timeStamp).toBeLessThanOrEqual(performance.now() - 4)
    expect(received[0]!.timeStamp).toBeGreaterThanOrEqual(before - 4)
    session.close()
  })

  it('re-lists on hot-plug, keeping the bound object of a port that stayed', async () => {
    const { state, bridge } = fakeBridge()
    const session = await openNativeMidi(bridge, 10)
    const keys = [...session.access.inputs.values()][0]!
    const handler = vi.fn()
    keys.onmidimessage = handler
    const changed = vi.fn()
    session.access.onstatechange = changed

    state.inputs = [
      { id: 'Keys', name: 'Keys' },
      { id: 'Pads', name: 'Pads' },
    ]
    state.version = 2
    await vi.advanceTimersByTimeAsync(10)
    expect(changed).toHaveBeenCalledTimes(1)
    const after = [...session.access.inputs.values()]
    expect(after.map((i) => i.id)).toEqual(['Keys', 'Pads'])
    expect(after[0]).toBe(keys)
    expect(after[0]!.onmidimessage).toBe(handler)

    // Unplugged.
    state.inputs = [{ id: 'Pads', name: 'Pads' }]
    state.version = 3
    await vi.advanceTimersByTimeAsync(10)
    expect(changed).toHaveBeenCalledTimes(2)
    expect([...session.access.inputs.values()].map((i) => i.id)).toEqual(['Pads'])

    // No change: no re-list.
    const lists = bridge.midiInputs.mock.calls.length
    await vi.advanceTimersByTimeAsync(30)
    expect(bridge.midiInputs.mock.calls.length).toBe(lists)
    session.close()
  })

  it('forwards the selection and stops polling once closed', async () => {
    const { bridge } = fakeBridge()
    const session = await openNativeMidi(bridge, 10)
    session.select('Keys')
    session.select(null)
    expect(bridge.midiSelectInput.mock.calls).toEqual([[{ id: 'Keys' }], [{ id: null }]])

    session.close()
    const polls = bridge.midiPoll.mock.calls.length
    await vi.advanceTimersByTimeAsync(50)
    expect(bridge.midiPoll.mock.calls.length).toBe(polls)
  })

  it('throws when the host has no MIDI system', async () => {
    const { state, bridge } = fakeBridge()
    state.available = false
    await expect(openNativeMidi(bridge, 10)).rejects.toThrow(/No MIDI/)
    expect(bridge.midiPoll).not.toHaveBeenCalled()
  })
})
