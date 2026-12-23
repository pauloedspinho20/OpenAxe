// @vitest-environment jsdom
import { act, fireEvent, render, renderHook } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { AppViewId } from '../appViews'
import { reloadThemeForTest, useTheme } from '../hooks/useTheme'
import { useGlobalMixerStore } from '../state/globalMixerStore'
import { useGraphStore } from '../state/graphStore'
import { useMidiManager } from '../state/midiManager'
import { usePresetManager } from '../state/presetManager'
import { useSelection } from '../state/selection'
import { useSettingsStore } from '../state/settingsStore'
import { resetTapsForTest, useTempoStore } from '../state/tempoStore'
import { setLooperRig } from '../midi/looperPedal'
import { SHORTCUTS } from './shortcuts'
import { useAppShortcuts, useShortcutAction, type AppShortcutsOptions } from './useAppShortcuts'

const VIEWS: AppViewId[] = ['rig', 'theory', 'tabs', 'player', 'visuals', 'capture']
const selectView = vi.fn()

function setup(options: Partial<AppShortcutsOptions> = {}) {
  return renderHook(() =>
    useAppShortcuts({
      activeView: 'rig',
      views: VIEWS,
      selectView,
      isPluginShell: false,
      enabled: true,
      ...options,
    }),
  )
}

const press = (key: string, init: object = {}) => fireEvent.keyDown(window, { key, ...init })
const metronomeOn = () => useTempoStore.getState().metronomeOn
const mixerOpen = () => useGlobalMixerStore.getState().isOpen

describe('useAppShortcuts', () => {
  beforeEach(() => {
    selectView.mockClear()
    resetTapsForTest()
    useTempoStore.setState({ metronomeOn: false, bpm: 120 })
    useGlobalMixerStore.setState({ isOpen: false })
    useSettingsStore.setState({ open: false })
    useMidiManager.setState({ open: false })
    usePresetManager.setState({ open: false })
    useGraphStore.setState({ masterMuted: false, blocks: [] })
    useSelection.getState().clear()
  })

  it('has no two shortcuts on the same key', () => {
    const keys = SHORTCUTS.map((s) => `${s.shift ? 'shift+' : ''}${s.key}`)
    expect(new Set(keys).size).toBe(keys.length)
  })

  it.each([
    ['m', mixerOpen],
    ['c', metronomeOn],
    ['o', () => useGraphStore.getState().masterMuted],
    ['s', () => useSettingsStore.getState().open],
    ['i', () => useMidiManager.getState().open],
    ['p', () => usePresetManager.getState().open],
  ])('%s switches on, then off', (key, state) => {
    setup()
    press(key)
    expect(state()).toBe(true)
    press(key.toUpperCase()) // Caps Lock
    expect(state()).toBe(false)
  })

  it('Shift+C taps the tempo and leaves the metronome alone', () => {
    const now = vi.spyOn(performance, 'now')
    setup()
    now.mockReturnValue(1000)
    press('C', { shiftKey: true })
    now.mockReturnValue(1600)
    press('C', { shiftKey: true })
    now.mockRestore()
    expect(useTempoStore.getState().bpm).toBe(100)
    expect(metronomeOn()).toBe(false)
  })

  it('Shift+T switches the theme, also over a dialog, and T alone does not', () => {
    localStorage.removeItem('openaxe:theme')
    reloadThemeForTest()
    setup()
    const { result } = renderHook(() => useTheme())
    render(<div role="dialog" />)
    act(() => void press('t'))
    expect(result.current.theme).toBe('dark')
    act(() => void press('T', { shiftKey: true }))
    expect(result.current.theme).toBe('light')
    act(() => void press('T', { shiftKey: true }))
    expect(result.current.theme).toBe('dark')
  })

  it('B bypasses the selected block, but not one without a bypass', () => {
    useGraphStore.setState({
      blocks: [
        { id: 'a', kind: 'delay', row: 0, col: 0 },
        { id: 'b', kind: 'mixer', row: 0, col: 1 },
      ] as never,
    })
    setup()
    const bypass = () => useGraphStore.getState().blocks.map((b) => b.bypass ?? false)
    press('b')
    expect(bypass()).toEqual([false, false])
    useSelection.setState({ selectedBlockId: 'a' })
    press('b')
    expect(bypass()).toEqual([true, false])
    useSelection.setState({ selectedBlockId: 'b' })
    press('b')
    expect(bypass()).toEqual([true, false])
  })

  it('R presses the looper switch', () => {
    const looperPedal = vi.fn()
    const unregister = setLooperRig({ looperPedal })
    setup()
    press('r')
    unregister()
    expect(looperPedal).toHaveBeenCalledWith({ action: 'cycle', pressed: true, hasRelease: false })
  })

  it('runs an action a component registered, until it unmounts', () => {
    setup()
    const run = vi.fn()
    const { unmount } = renderHook(() => useShortcutAction('nextPreset', { run }))
    press(']')
    unmount()
    press(']')
    expect(run).toHaveBeenCalledTimes(1)
  })

  it('Shift+number chooses a view, whatever the layout types', () => {
    setup()
    press('#', { code: 'Digit3', shiftKey: true })
    expect(selectView).toHaveBeenCalledWith('tabs')
    selectView.mockClear()
    press('&', { code: 'Digit7', shiftKey: true })
    press('!', { code: 'Digit1', shiftKey: true }) // already here
    expect(selectView).not.toHaveBeenCalled()
  })

  it('keeps the RIG keys to the RIG view', () => {
    setup({ activeView: 'player' })
    press('p')
    expect(usePresetManager.getState().open).toBe(false)
    press('c')
    expect(metronomeOn()).toBe(true)
  })

  it('has no mixer key in a plugin, and no keys during a tour', () => {
    const { unmount } = setup({ isPluginShell: true })
    press('m')
    expect(mixerOpen()).toBe(false)
    unmount()
    setup({ enabled: false })
    press('c')
    expect(metronomeOn()).toBe(false)
  })

  it('ignores modifiers, key repeat and typing', () => {
    setup()
    press('c', { ctrlKey: true })
    press('c', { metaKey: true })
    press('c', { altKey: true })
    press('c', { repeat: true })
    const { getByTestId } = render(<input data-testid="name" />)
    fireEvent.keyDown(getByTestId('name'), { key: 'c' })
    expect(metronomeOn()).toBe(false)
  })

  it('leaves letters to the tab editor and open menus', () => {
    setup()
    const { getByText } = render(
      <>
        <div data-tab-editor>
          <button>note</button>
        </div>
        <div role="menu">
          <button>item</button>
        </div>
      </>,
    )
    fireEvent.keyDown(getByText('note'), { key: 'c' })
    fireEvent.keyDown(getByText('item'), { key: 'c' })
    expect(metronomeOn()).toBe(false)
  })

  it('over a dialog, only closes that dialog or runs keys that open nothing', () => {
    setup()
    useSettingsStore.setState({ open: true })
    const { rerender } = render(<div role="dialog" />)
    press('m')
    expect(mixerOpen()).toBe(false)
    press('c')
    expect(metronomeOn()).toBe(true)
    // A question on top of it has to be answered first.
    rerender(
      <>
        <div role="dialog" />
        <div role="dialog" />
      </>,
    )
    press('s')
    expect(useSettingsStore.getState().open).toBe(true)
    rerender(<div role="dialog" />)
    press('s')
    expect(useSettingsStore.getState().open).toBe(false)
  })

  it('does nothing behind the power-on screen', () => {
    setup()
    render(<div role="dialog" aria-modal="true" />)
    press('c')
    expect(metronomeOn()).toBe(false)
  })
})
