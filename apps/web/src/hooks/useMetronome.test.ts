// @vitest-environment jsdom
import { act, renderHook } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

const shell = vi.hoisted(() => ({ kind: 'browser' }))
const click = vi.hoisted(() => ({ start: vi.fn(), stop: vi.fn(), dispose: vi.fn() }))
vi.mock('../native/openaxe', () => ({ getShellKind: () => shell.kind }))
vi.mock('../audio/metronome', () => ({
  Metronome: class {
    start = click.start
    stop = click.stop
    dispose = click.dispose
  },
}))

import { useTempoStore } from '../state/tempoStore'
import { useMetronome } from './useMetronome'

describe('useMetronome', () => {
  afterEach(() => {
    act(() => useTempoStore.getState().setMetronomeOn(false))
    vi.clearAllMocks()
  })

  it('plays the core click in the browser once the engine is on', () => {
    shell.kind = 'browser'
    const rig = { setMetronomeEnabled: vi.fn() }
    renderHook(() => useMetronome(rig))
    act(() => useTempoStore.getState().setMetronomeOn(true))
    expect(rig.setMetronomeEnabled).toHaveBeenLastCalledWith(true)
    expect(click.start).not.toHaveBeenCalled()
  })

  it('plays the Web Audio click in a plugin, which has no core metronome', () => {
    shell.kind = 'plugin'
    const rig = { setMetronomeEnabled: vi.fn() }
    renderHook(() => useMetronome(rig))
    act(() => useTempoStore.getState().setMetronomeOn(true))
    expect(click.start).toHaveBeenCalled()
    expect(rig.setMetronomeEnabled).not.toHaveBeenCalled()
  })
})
