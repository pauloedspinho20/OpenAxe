// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { actionLabel } from '../midi/actions'
import { createEmptyPresetBank, normalizePresetBank } from '../presets/presetBankStore'
import type { Preset, PresetRig } from '../presets/types'
import { useGraphStore } from '../state/graphStore'
import { placementMark } from '../state/placedBlocks'
import { usePresetBankStore } from '../state/presetBankStore'

const { applyPresetMock } = vi.hoisted(() => ({ applyPresetMock: vi.fn() }))
vi.mock('../presets/apply', () => ({ applyPreset: applyPresetMock }))
vi.mock('../presets/presetStore', () => ({
  getPreset: vi.fn(async (id: string) => ({ id, name: id, blocks: [], edges: [] })),
}))

const { SceneNavigator } = await import('./sceneNavigator')
const { executeMidiAction } = await import('../midi/dispatch')

const active = () => usePresetBankStore.getState().active
const scene = () => useGraphStore.getState().activeScene
const loaded = () => applyPresetMock.mock.calls.map(([, preset]) => (preset as Preset).id)

/** Presets with eight scenes (issue #712): what MIDI, keys and gestures drive. */
describe('preset navigation', () => {
  beforeEach(() => {
    applyPresetMock.mockReset()
    applyPresetMock.mockImplementation(async () => {
      await new Promise((r) => setTimeout(r, 5))
      useGraphStore.getState().loadGraph([], [], 1, false)
      return { missingAssets: [] }
    })
    useGraphStore.getState().loadGraph([], [], 1, false)
    const bank = createEmptyPresetBank()
    bank.slots[0] = 'a'
    bank.slots[7] = 'b'
    bank.slots[500] = 'c'
    bank.active = 7
    usePresetBankStore.getState().hydrate(bank)
    SceneNavigator.setTarget({
      rig: { listBlockIds: () => [] } as unknown as PresetRig,
      context: {} as AudioContext,
    })
  })
  afterEach(() => {
    SceneNavigator.setTarget(null)
    useGraphStore.getState().loadGraph([], [], 1, false)
  })

  it('starts on the preset that was loaded last', async () => {
    await SceneNavigator.reloadActive()
    expect([active(), loaded()]).toEqual([7, ['b']])
  })

  it('counts a block as placed during the load from the moment it was asked for', async () => {
    const mark = placementMark()
    useGraphStore.getState().addBlock('phaser', 0, 3)
    await SceneNavigator.reloadActive()
    await SceneNavigator.reloadActive(mark)
    const marks = applyPresetMock.mock.calls.map((call) => call[4])
    expect(marks).toEqual([mark + 1, mark])
  })

  it('keeps a block placed while an empty slot clears the grid', async () => {
    usePresetBankStore.getState().setActive(3)
    useGraphStore.getState().addBlock('chorus', 0, 0)
    const cleared = SceneNavigator.reloadActive()
    const id = useGraphStore.getState().addBlock('phaser', 0, 3)
    await cleared
    expect(useGraphStore.getState().blocks.map((b) => b.id)).toEqual([id])
  })

  it('steps over empty slots and round the ends', async () => {
    await SceneNavigator.nextPreset()
    expect(active()).toBe(500)
    await SceneNavigator.nextPreset()
    expect(active()).toBe(0)
    await SceneNavigator.prevPreset()
    expect(active()).toBe(500)
    expect(loaded()).toEqual(['c', 'a', 'c'])
  })

  it('counts quick presses, and loads only the last', async () => {
    void SceneNavigator.nextPreset()
    await SceneNavigator.nextPreset()
    expect(active()).toBe(0)
    expect(loaded()).toEqual(['a'])
  })

  it('maps MIDI slots to scenes and MIDI scenes to presets', async () => {
    executeMidiAction({ kind: 'slot', slot: 4 })
    expect(scene()).toBe(4)
    executeMidiAction({ kind: 'nextSlot' })
    expect(scene()).toBe(5)
    executeMidiAction({ kind: 'slot', slot: 0 })
    executeMidiAction({ kind: 'prevSlot' })
    expect(scene()).toBe(7)
    expect(applyPresetMock).not.toHaveBeenCalled()
    executeMidiAction({ kind: 'scene', scene: 0 })
    await vi.waitFor(() => expect(loaded()).toEqual(['a']))
    expect(actionLabel({ kind: 'scene', scene: 299 })).toBe('Preset 300')
    expect(actionLabel({ kind: 'slot', slot: 1 })).toBe('Scene 2')
  })

  it('applies a scene sent with a preset change to the new preset', async () => {
    executeMidiAction({ kind: 'nextScene' })
    executeMidiAction({ kind: 'slot', slot: 6 })
    await vi.waitFor(() => expect(scene()).toBe(6))
    expect(loaded()).toEqual(['c'])
  })

  it('goes to a scene of a preset, loading it only when it is not the current one', async () => {
    await SceneNavigator.goToRig('c', 3)
    await vi.waitFor(() => expect(scene()).toBe(3))
    await SceneNavigator.goToRig('c', 5)
    expect([active(), scene(), loaded()]).toEqual([500, 5, ['c']])
    await SceneNavigator.goToRig('deleted', 1)
    expect([active(), scene()]).toEqual([500, 5])
  })

  it('refuses a number outside the list and keeps the current preset', async () => {
    await SceneNavigator.goToPreset(7)
    expect(await SceneNavigator.goToPreset(512)).toMatchObject({ ok: false })
    expect(active()).toBe(7)
  })

  it('remembers the preset, and ignores a damaged number', () => {
    const bank = createEmptyPresetBank()
    expect(normalizePresetBank({ ...bank, active: 9 })!.active).toBe(9)
    expect(normalizePresetBank({ ...bank, active: 512 })).not.toHaveProperty('active')
    expect(normalizePresetBank({ ...bank, active: 'x' })).not.toHaveProperty('active')
  })
})
