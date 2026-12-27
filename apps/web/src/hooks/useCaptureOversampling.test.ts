// @vitest-environment jsdom
import { act, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useSettingsStore } from '../state/settingsStore'
import { useCaptureOversampling, useCaptureOversamplingSync } from './useCaptureOversampling'

const shell = vi.hoisted(() => ({ kind: 'web' }))
vi.mock('../native/openaxe', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../native/openaxe')>()),
  getShellKind: () => shell.kind,
}))

const setup = () => {
  const rig = { setModelOversampling: vi.fn() }
  const { result } = renderHook(() => {
    useCaptureOversamplingSync(rig)
    return useCaptureOversampling()
  })
  return { sent: rig.setModelOversampling, result }
}

describe('useCaptureOversampling', () => {
  beforeEach(() =>
    useSettingsStore.setState({ oversampleCaptures: false, instanceOversampling: null }),
  )
  afterEach(() => {
    shell.kind = 'web'
  })

  it('sends the setting of the app, and each change of it', () => {
    const { sent, result } = setup()
    act(() => result.current[1](true))
    expect(sent.mock.calls).toEqual([[false], [true]])
    expect(useSettingsStore.getState().oversampleCaptures).toBe(true)
  })

  it('follows the instance in a plugin, and leaves the setting of the app alone', () => {
    shell.kind = 'plugin'
    useSettingsStore.setState({ oversampleCaptures: true })
    const { sent, result } = setup()
    expect(sent).not.toHaveBeenCalled() // until the plugin has said what it has
    act(() => useSettingsStore.getState().setInstanceOversampling(false))
    act(() => result.current[1](true))
    expect(sent.mock.calls).toEqual([[false], [true]])
    act(() => result.current[1](false))
    expect(useSettingsStore.getState().oversampleCaptures).toBe(true)
  })
})
