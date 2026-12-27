// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { renderHook } from '@testing-library/react'
import type { GraphRig } from '../engine/GraphRig'
import { getShellKind } from '../native/openaxe'
import { useGraphStore } from '../state/graphStore'
import { useCurrentPresetStore } from '../state/currentPresetStore'
import { useSettingsStore } from '../state/settingsStore'
import { useUnsavedChangesUnloadGuard } from './useUnsavedChangesUnloadGuard'

vi.mock('../native/openaxe', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../native/openaxe')>()),
  getShellKind: vi.fn(() => 'web'),
}))

const fakeRig = { getBlock: () => null } as unknown as GraphRig

/** Fires a cancelable beforeunload; true when the page asked the browser to confirm. */
function tryToLeave(): boolean {
  const e = new Event('beforeunload', { cancelable: true })
  window.dispatchEvent(e)
  return e.defaultPrevented
}

describe('useUnsavedChangesUnloadGuard', () => {
  beforeEach(() => {
    // Vitest runs with DEV on, where the guard is off.
    vi.stubEnv('DEV', false)
    vi.mocked(getShellKind).mockReturnValue('web')
    useGraphStore.setState({ blocks: [], edges: [], masterLevel: 1, masterMuted: false })
    useCurrentPresetStore.getState().setSaved(null)
    useCurrentPresetStore.setState({ switching: false })
    useSettingsStore.setState({ warnUnsavedPreset: true })
  })
  afterEach(() => {
    vi.clearAllMocks()
    vi.unstubAllEnvs()
  })

  it('always asks before leaving on the web, even when nothing is unsaved', () => {
    const { unmount } = renderHook(() => useUnsavedChangesUnloadGuard(fakeRig))
    expect(tryToLeave()).toBe(true)
    unmount()
    expect(tryToLeave()).toBe(false)
  })

  it('asks before leaving with unsaved changes', () => {
    useGraphStore.getState().addBlock('compressor', 0, 0)
    renderHook(() => useUnsavedChangesUnloadGuard(fakeRig))
    expect(tryToLeave()).toBe(true)
  })

  it('still asks before closing the tab when preset-switch warning is turned off', () => {
    useSettingsStore.setState({ warnUnsavedPreset: false })
    renderHook(() => useUnsavedChangesUnloadGuard(fakeRig))
    expect(tryToLeave()).toBe(true)
  })

  it('never asks on the dev server', () => {
    vi.stubEnv('DEV', true)
    renderHook(() => useUnsavedChangesUnloadGuard(fakeRig))
    expect(tryToLeave()).toBe(false)
  })

  it('stays out of the desktop and plugin shells', () => {
    vi.mocked(getShellKind).mockReturnValue('desktop')
    useGraphStore.getState().addBlock('compressor', 0, 0)
    renderHook(() => useUnsavedChangesUnloadGuard(fakeRig))
    expect(tryToLeave()).toBe(false)

    vi.mocked(getShellKind).mockReturnValue('plugin')
    renderHook(() => useUnsavedChangesUnloadGuard(fakeRig))
    expect(tryToLeave()).toBe(false)
  })
})
