// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, renderHook } from '@testing-library/react'
import { useIsCoarsePointer, useIsMobile, useMediaQuery, useViewport } from './useViewport'

type ChangeListener = () => void

function createMatchMediaMock(initial: Record<string, boolean> = {}) {
  const state = new Map<string, boolean>(Object.entries(initial))
  const listeners = new Map<string, Set<ChangeListener>>()

  const matchMedia = vi.fn((query: string) => ({
    get matches() {
      return state.get(query) ?? false
    },
    media: query,
    onchange: null,
    addEventListener: (_type: string, listener: ChangeListener) => {
      let set = listeners.get(query)
      if (!set) {
        set = new Set()
        listeners.set(query, set)
      }
      set.add(listener)
    },
    removeEventListener: (_type: string, listener: ChangeListener) => {
      listeners.get(query)?.delete(listener)
    },
    addListener: () => {},
    removeListener: () => {},
    dispatchEvent: () => true,
  }))

  const setMatches = (query: string, matches: boolean) => {
    state.set(query, matches)
    listeners.get(query)?.forEach((listener) => listener())
  }

  return { matchMedia, setMatches }
}

describe('hooks/useViewport', () => {
  const originalMatchMedia = window.matchMedia

  beforeEach(() => {
    vi.restoreAllMocks()
  })

  afterEach(() => {
    Object.defineProperty(window, 'matchMedia', {
      configurable: true,
      writable: true,
      value: originalMatchMedia,
    })
  })

  it('returns false safely when window.matchMedia is unavailable', () => {
    Object.defineProperty(window, 'matchMedia', {
      configurable: true,
      writable: true,
      value: undefined,
    })
    const { result } = renderHook(() => useViewport())
    expect(result.current).toEqual({
      isSmallPhone: false,
      isMobile: false,
      isNarrow: false,
      isCoarse: false,
    })
  })

  it('tracks media queries and updates reactively on change events', () => {
    const mock = createMatchMediaMock({
      '(max-width: 720px)': false,
      '(pointer: coarse)': true,
    })
    Object.defineProperty(window, 'matchMedia', {
      configurable: true,
      writable: true,
      value: mock.matchMedia,
    })

    const mobileHook = renderHook(() => useIsMobile())
    const coarseHook = renderHook(() => useIsCoarsePointer())
    const customHook = renderHook(() => useMediaQuery('(max-width: 500px)'))

    expect(mobileHook.result.current).toBe(false)
    expect(coarseHook.result.current).toBe(true)
    expect(customHook.result.current).toBe(false)

    act(() => {
      mock.setMatches('(max-width: 720px)', true)
      mock.setMatches('(pointer: coarse)', false)
    })

    expect(mobileHook.result.current).toBe(true)
    expect(coarseHook.result.current).toBe(false)
  })

  it('combines mobile, narrow, smallPhone, and coarse flags in useViewport', () => {
    const mock = createMatchMediaMock({
      '(max-width: 640px)': false,
      '(max-width: 720px)': true,
      '(max-width: 920px)': true,
      '(pointer: coarse)': true,
    })
    Object.defineProperty(window, 'matchMedia', {
      configurable: true,
      writable: true,
      value: mock.matchMedia,
    })

    const { result } = renderHook(() => useViewport())
    expect(result.current).toEqual({
      isSmallPhone: false,
      isMobile: true,
      isNarrow: true,
      isCoarse: true,
    })

    act(() => {
      mock.setMatches('(max-width: 640px)', true)
    })
    expect(result.current.isSmallPhone).toBe(true)
  })
})
