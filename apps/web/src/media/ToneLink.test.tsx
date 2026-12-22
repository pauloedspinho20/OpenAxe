// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, renderHook, screen, waitFor } from '@testing-library/react'
import { setPresetScenesForTests } from '../config/presetScenes'
import { usePresetBankStore } from '../state/presetBankStore'
import { createEmptyPresetBank } from '../presets/presetBankStore'
import type { SongTone } from './mediaDb'
import { START_KEY, type ToneSection } from './tone'

const { goToRig } = vi.hoisted(() => ({ goToRig: vi.fn(async () => undefined) }))
vi.mock('../scenes/sceneNavigator', () => ({ SceneNavigator: { goToRig, isReady: () => true } }))
vi.mock('../presets/presetStore', () => ({
  getPreset: vi.fn(async () => null),
  listPresets: vi.fn(async () => [
    { id: 'lead', name: 'Lead', scenes: [{ name: 'Verse' }, { name: '' }] },
    { id: 'clean', name: 'Clean' },
    { id: 'loose', name: 'Unplaced' },
  ]),
}))
const { ToneLink, useToneFollower } = await import('./ToneLink')

const sections: ToneSection[] = [
  { key: START_KEY, label: 'Start', at: 0 },
  { key: 'm1', label: 'Solo', at: 10 },
]
const tone: SongTone = {
  scene: null,
  sections: {},
  follow: true,
  rig: { [START_KEY]: { presetId: 'clean', scene: 0 }, m1: { presetId: 'lead', scene: 2 } },
}

describe('song tone with preset scenes', () => {
  beforeEach(() => {
    setPresetScenesForTests(true)
    goToRig.mockClear()
    const bank = createEmptyPresetBank()
    bank.slots[2] = 'clean'
    bank.slots[9] = 'lead'
    usePresetBankStore.getState().hydrate(bank)
  })
  afterEach(() => {
    cleanup()
    setPresetScenesForTests(false)
  })

  it('links a section to a preset, then to one of its scenes', async () => {
    const onChange = vi.fn()
    const pick = (name: string, option: string) => {
      fireEvent.click(screen.getByLabelText(name))
      const item = screen.getByRole('option', { name: option })
      fireEvent.mouseDown(item)
      fireEvent.click(item)
    }
    const { rerender } = render(<ToneLink tone={null} sections={sections} onChange={onChange} />)
    fireEvent.click(screen.getByLabelText('Preset for Solo'))
    await waitFor(() => expect(screen.getByRole('option', { name: 'Lead' })).toBeTruthy())
    expect(screen.queryByRole('option', { name: 'Unplaced' })).toBeNull()
    fireEvent.click(screen.getByLabelText('Preset for Solo'))
    pick('Preset for Solo', 'Lead')
    const linked = onChange.mock.calls[0]![0] as SongTone
    expect(linked.rig).toEqual({ m1: { presetId: 'lead', scene: 0 } })
    rerender(<ToneLink tone={linked} sections={sections} onChange={onChange} />)
    expect(screen.getByLabelText('Scene for Solo').textContent).toContain('1 · Verse')
    pick('Scene for Solo', 'Scene 6')
    expect((onChange.mock.calls[1]![0] as SongTone).rig!.m1!.scene).toBe(5)
  })

  it('follows sections while playing and stays put when stopped', () => {
    const { rerender } = renderHook(
      ({ at, playing }) => useToneFollower(tone, sections, at, playing),
      { initialProps: { at: 0, playing: false } },
    )
    expect(goToRig.mock.calls).toEqual([['clean', 0]])
    rerender({ at: 11, playing: true })
    expect(goToRig.mock.lastCall).toEqual(['lead', 2])
    goToRig.mockClear()
    rerender({ at: 11, playing: false })
    expect(goToRig).not.toHaveBeenCalled()
  })
})
