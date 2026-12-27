// @vitest-environment node
// midiAccess on the desktop shell (issue #594): no Web MIDI there, so it runs
// on the shell's bridge (nativeMidi.ts) and the same mapping logic applies.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { OpenAxeMidiPoll } from '../native/openaxe'

const { executeMidiActionMock, bridge, state, midiSetDevices } = vi.hoisted(() => {
  const state = {
    available: true,
    queue: [] as Array<{ input: string; bytes: number[]; ageMs: number }>,
  }
  const bridge = {
    midiInputs: vi.fn(async () => ({
      ok: true,
      available: state.available,
      backend: 'core',
      inputs: [
        { id: 'Keys', name: 'Keys' },
        { id: 'Board', name: 'Board' },
      ],
      version: 1,
      selected: null,
    })),
    midiSelectInput: vi.fn(async () => ({ ok: true })),
    // Selecting an input persists the MIDI config through the shell's store.
    storagePut: vi.fn(async () => ({ ok: true })),
    midiPoll: vi.fn(async () => {
      const events = state.queue
      state.queue = []
      return { ok: true, version: 1, events, dropped: 0 }
    }),
  }
  // Older shells have no device rules, so a test that needs them adds this.
  const midiSetDevices = vi.fn(async (_rules: { looper: unknown[] }) => ({ ok: true }))
  return { executeMidiActionMock: vi.fn(), bridge, state, midiSetDevices }
})
vi.mock('./dispatch', () => ({
  executeMidiAction: executeMidiActionMock,
  executeMidiParamAction: vi.fn(),
}))
vi.mock('../native/openaxe', () => ({
  getShellKind: () => 'desktop',
  getOpenAxe: () => bridge,
}))

const { useMidiStore } = await import('../state/midiStore')
const { useMidiManager } = await import('../state/midiManager')
const { requestMidiAccess, autoConnectIfPermitted, disconnectMidi, isMidiSupported } =
  await import('./midiAccess')

function queue(input: string, ...bytes: number[]): void {
  state.queue.push({ input, bytes, ageMs: 1 } satisfies OpenAxeMidiPoll['events'][number])
}

describe('midiAccess on the desktop shell', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    executeMidiActionMock.mockClear()
    bridge.midiSelectInput.mockClear()
    state.available = true
    state.queue = []
    useMidiStore.setState({
      supported: false,
      permission: 'unknown',
      error: null,
      inputs: [],
      selectedInputId: null,
      mappings: [
        {
          id: 'm1',
          match: { type: 'pc', channel: 0, number: 3 },
          action: { kind: 'slot', slot: 3 },
        },
      ],
      learning: null,
      lastMessage: null,
      loaded: true,
    })
    useMidiManager.setState({ open: false })
  })
  afterEach(() => {
    disconnectMidi()
    vi.useRealTimers()
  })

  it('is supported without Web MIDI and connects with no permission prompt', async () => {
    expect(isMidiSupported()).toBe(true)
    await autoConnectIfPermitted()
    expect(useMidiStore.getState().permission).toBe('granted')
    expect(useMidiStore.getState().inputs.map((i) => i.id)).toEqual(['Keys', 'Board'])
  })

  it('runs the rig mappings on messages the shell received', async () => {
    await requestMidiAccess()
    queue('Board', 0xc0, 3)
    await vi.advanceTimersByTimeAsync(20)
    expect(executeMidiActionMock).toHaveBeenCalledWith({ kind: 'slot', slot: 3 }, expect.anything())
    expect(useMidiStore.getState().lastMessage).toMatchObject({ type: 'pc', number: 3 })
  })

  it('leaves the Looper pedals to the shell, and says which they are (#716)', async () => {
    const mapping = (id: string, number: number, action: object, match = {}) => ({
      id,
      match: { type: 'cc', channel: 0, number, ...match },
      action,
    })
    Object.assign(bridge, { midiSetDevices })
    await requestMidiAccess()
    const sent = () => midiSetDevices.mock.lastCall?.[0].looper
    useMidiStore.setState({
      mappings: [
        mapping('a', 20, { kind: 'looper', command: 'record' }),
        mapping('b', 20, { kind: 'slot', slot: 1 }, { deviceId: 'Keys' }),
        mapping('c', 21, { kind: 'slot', slot: 2 }),
      ] as never,
    })
    const record = { type: 'cc', channel: 0, number: 20, command: 0, hasRelease: false }
    // The Keys' own switch 20 does something else, so there it is not the Looper's.
    const pedals = [record, { ...record, command: -1, input: 'Keys' }]
    expect(sent()).toEqual(pedals)

    executeMidiActionMock.mockClear()
    queue('Board', 0xb0, 20, 127)
    queue('Board', 0xb0, 20, 0)
    await vi.advanceTimersByTimeAsync(20)
    expect(executeMidiActionMock).not.toHaveBeenCalled()
    expect(sent()?.[0]).toEqual({ ...record, hasRelease: true })

    // Pressing a switch to see or learn what it sends must not touch the loop.
    useMidiManager.setState({ open: true })
    expect(sent()).toEqual([])
    useMidiManager.setState({ open: false })
    expect(sent()).toHaveLength(2)
    Reflect.deleteProperty(bridge, 'midiSetDevices')
  })

  it('tells the shell which input to feed the synth from, and filters the UI the same way', async () => {
    await requestMidiAccess()
    expect(bridge.midiSelectInput).toHaveBeenLastCalledWith({ id: null })
    useMidiStore.getState().selectInput('Keys')
    expect(bridge.midiSelectInput).toHaveBeenLastCalledWith({ id: 'Keys' })
    queue('Board', 0xc0, 3)
    await vi.advanceTimersByTimeAsync(20)
    expect(executeMidiActionMock).not.toHaveBeenCalled()
  })

  it('reports a host without a MIDI system like a denied permission', async () => {
    state.available = false
    await requestMidiAccess()
    expect(useMidiStore.getState().permission).toBe('denied')
    expect(useMidiStore.getState().error).toMatch(/No MIDI/)
  })
})
