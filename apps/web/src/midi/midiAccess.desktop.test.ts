// @vitest-environment node
// midiAccess on the desktop shell (issue #594): no Web MIDI there, so it runs
// on the shell's bridge (nativeMidi.ts) and the same mapping logic applies.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { OpenAxeMidiPoll } from '../native/openaxe'

const { executeMidiActionMock, bridge, state } = vi.hoisted(() => {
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
  return { executeMidiActionMock: vi.fn(), bridge, state }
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
    expect(executeMidiActionMock).toHaveBeenCalledWith({ kind: 'slot', slot: 3 })
    expect(useMidiStore.getState().lastMessage).toMatchObject({ type: 'pc', number: 3 })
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
