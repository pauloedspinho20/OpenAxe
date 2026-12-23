// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useGraphStore } from '../state/graphStore'
import { useMidiManager } from '../state/midiManager'
import { useMidiStore } from '../state/midiStore'

const { hostMidi, nextPreset } = vi.hoisted(() => ({ hostMidi: vi.fn(), nextPreset: vi.fn() }))
vi.mock('../native/openaxe', async (original) => ({
  ...(await original<object>()),
  getShellKind: () => 'plugin',
  getOpenAxe: () => ({ hostMidi, storagePut: async () => ({ ok: true }) }),
}))

const { SceneNavigator } = await import('../scenes/sceneNavigator')
const { armLearn, autoConnectIfPermitted, disconnectMidi, onMidiNote } =
  await import('./midiAccess')

let events: number[][] = []
let engine = { sceneChanges: 4, scene: 0 }
const scene = () => useGraphStore.getState().activeScene
const sentMaps = () =>
  hostMidi.mock.calls.flatMap(([args]) => (args.op === 'map' ? [args.mappings] : []))
const map = (id: string, number: number, action: object, match = {}) => ({
  id,
  match: { type: 'cc', channel: 0, number, ...match },
  action,
})

describe('MIDI from the DAW', () => {
  beforeEach(async () => {
    vi.spyOn(SceneNavigator, 'nextPreset').mockImplementation(nextPreset)
    nextPreset.mockReset()
    events = []
    engine = { sceneChanges: 4, scene: 0 }
    hostMidi.mockReset()
    hostMidi.mockImplementation(async ({ op }: { op: string }) =>
      op === 'poll' ? { ok: true, events: events.splice(0), ...engine } : { ok: true },
    )
    useGraphStore.getState().loadGraph([], [], 1, false)
    useMidiStore.setState({
      loaded: true,
      devices: {},
      learning: null,
      mappings: [
        map('a', 20, { kind: 'slot', slot: 2 }),
        map('b', 21, { kind: 'nextScene' }),
        map('c', 22, { kind: 'nextSlot' }, { deviceId: 'some-pedal' }),
      ] as never,
    })
    await autoConnectIfPermitted()
  })
  afterEach(() => {
    disconnectMidi()
    useGraphStore.getState().loadGraph([], [], 1, false)
  })

  it('gives the engine the scene pedals, and again when they change', () => {
    expect(sentMaps()).toEqual([[{ type: 'cc', channel: 0, number: 20, action: 'slot', slot: 2 }]])
    useMidiStore.getState().clearMapping('a')
    expect(sentMaps().at(-1)).toEqual([])
  })

  it('gives the engine the Looper pedals too (#716)', async () => {
    useMidiStore.setState({
      mappings: [map('l', 30, { kind: 'looper', command: 'cycle' })] as never,
    })
    const pedal = { type: 'cc', channel: 0, number: 30, action: 'looper', command: 9 }
    expect(sentMaps().at(-1)).toEqual([{ ...pedal, hasRelease: false }])
    events = [
      [0xb0, 30, 127],
      [0xb0, 30, 0],
    ]
    await vi.waitFor(() => expect(sentMaps().at(-1)).toEqual([{ ...pedal, hasRelease: true }]))
  })

  it('keeps the engine off the pedals while mappings are edited, and off notes others take', () => {
    const held = () =>
      hostMidi.mock.calls.flatMap(([args]) => (args.op === 'hold' ? [args.what] : []))
    const maps = sentMaps().length
    expect(held()).toEqual(['none'])
    useMidiManager.setState({ open: true })
    useMidiManager.setState({ open: false })
    const stop = onMidiNote(() => true)
    armLearn({ kind: 'slot', slot: 7 })
    useMidiStore.getState().cancelLearn()
    stop()
    expect(held()).toEqual(['none', 'all', 'none', 'notes', 'all', 'notes', 'none'])
    // The DAW saves the mappings with the project, so they stay as they are.
    expect(sentMaps()).toHaveLength(maps)
  })

  it('follows the scene the engine changed to, without changing it a second time', async () => {
    const select = vi.spyOn(SceneNavigator, 'selectPresetScene')
    engine = { sceneChanges: 5, scene: 2 }
    events = [[0xb0, 20, 127]]
    await vi.waitFor(() => expect(scene()).toBe(2))
    await new Promise((r) => setTimeout(r, 70))
    expect(select).toHaveBeenCalledTimes(1)
  })

  it('leaves a scene chosen in the window alone', async () => {
    useGraphStore.getState().selectScene(6)
    await new Promise((r) => setTimeout(r, 70))
    expect(scene()).toBe(6)
  })

  it('changes preset itself, and learns from the DAW', async () => {
    events = [[0xb0, 21, 127]]
    await vi.waitFor(() => expect(nextPreset).toHaveBeenCalledTimes(1))
    armLearn({ kind: 'slot', slot: 7 })
    events = [[0xc3, 9, 0]]
    await vi.waitFor(() =>
      expect(sentMaps().at(-1)).toContainEqual({
        type: 'pc',
        channel: 3,
        number: 9,
        action: 'slot',
        slot: 7,
      }),
    )
  })
})
