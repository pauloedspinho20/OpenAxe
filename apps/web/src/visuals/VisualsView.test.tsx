// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'

import { SCENES } from './registry'
import { useVisualsStore } from './visualsStore'
import { VisualsView } from './VisualsView'

vi.mock('./engine/VisualsEngine', () => {
  class MockVisualsEngine {
    backend = 'WebGL2'
    features = null
    displayFps = 60
    init = vi.fn().mockResolvedValue(undefined)
    dispose = vi.fn()
    setViewport = vi.fn()
    setTaps = vi.fn()
    setAnalysis = vi.fn()
    setPerformance = vi.fn()
    setPaused = vi.fn()
    loadScene = vi.fn().mockResolvedValue(undefined)
    setParams = vi.fn()
    setModulations = vi.fn()
    action = vi.fn()
    pointer = vi.fn()
    setFixedSize = vi.fn()
  }
  return { VisualsEngine: MockVisualsEngine }
})

vi.mock('./engine/recorder', () => ({
  recordingSupported: vi.fn(() => false),
  startRecording: vi.fn(),
  downloadBlob: vi.fn(),
}))

function stubMatchMedia(mobile: boolean) {
  Object.defineProperty(window, 'matchMedia', {
    configurable: true,
    writable: true,
    value: vi.fn((query: string) => ({
      matches: mobile && query.includes('max-width: 720px'),
      media: query,
      onchange: null,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      addListener: vi.fn(),
      removeListener: vi.fn(),
      dispatchEvent: () => true,
    })),
  })
}

describe('VisualsView', () => {
  const originalMatchMedia = window.matchMedia
  const originalResizeObserver = globalThis.ResizeObserver

  beforeEach(() => {
    class MockResizeObserver {
      observe = vi.fn()
      unobserve = vi.fn()
      disconnect = vi.fn()
    }
    vi.stubGlobal('ResizeObserver', MockResizeObserver)
    useVisualsStore.setState({
      sceneId: SCENES[0]!.id,
      panelOpen: true,
      listOpen: true,
    })
  })

  afterEach(() => {
    cleanup()
    Object.defineProperty(window, 'matchMedia', {
      configurable: true,
      writable: true,
      value: originalMatchMedia,
    })
    if (originalResizeObserver) {
      vi.stubGlobal('ResizeObserver', originalResizeObserver)
    } else {
      vi.unstubAllGlobals()
    }
  })

  it('uses docked Visuals and Controls BottomSheets on mobile', async () => {
    stubMatchMedia(true)
    const first = SCENES[0]!
    const second = SCENES[1]!

    render(
      <VisualsView active context={null} rig={null} outputAnalyser={null} inputAnalyser={null} />,
    )

    await waitFor(() => expect(screen.getByText('WebGL2')).toBeInTheDocument())

    expect(screen.queryByRole('button', { name: 'List' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Panel' })).not.toBeInTheDocument()
    expect(screen.queryByRole('complementary')).not.toBeInTheDocument()
    expect(screen.queryByRole('dialog', { name: 'Visuals' })).not.toBeInTheDocument()
    expect(screen.queryByRole('dialog', { name: `${first.name} controls` })).not.toBeInTheDocument()
    expect(screen.queryByRole('navigation', { name: 'Visuals' })).not.toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: 'Visuals' }))
    const visualsSheet = screen.getByRole('dialog', { name: 'Visuals' })
    expect(visualsSheet).toBeInTheDocument()
    const nav = screen.getByRole('navigation', { name: 'Visuals' })
    expect(visualsSheet).toContainElement(nav)

    fireEvent.click(screen.getByRole('button', { name: second.name }))
    expect(useVisualsStore.getState().sceneId).toBe(second.id)

    fireEvent.click(screen.getByRole('button', { name: 'Controls' }))
    expect(screen.queryByRole('dialog', { name: 'Visuals' })).not.toBeInTheDocument()
    const controlsSheet = screen.getByRole('dialog', { name: `${second.name} controls` })
    expect(controlsSheet).toBeInTheDocument()
    expect(screen.getByText('Reset scene params')).toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: 'Close' }))
    expect(
      screen.queryByRole('dialog', { name: `${second.name} controls` }),
    ).not.toBeInTheDocument()
  })

  it('keeps inline List and Panel layout on desktop', async () => {
    stubMatchMedia(false)
    const first = SCENES[0]!

    render(
      <VisualsView active context={null} rig={null} outputAnalyser={null} inputAnalyser={null} />,
    )

    await waitFor(() => expect(screen.getByText('WebGL2')).toBeInTheDocument())

    expect(screen.getByRole('button', { name: 'List' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Panel' })).toBeInTheDocument()
    expect(screen.getByRole('navigation', { name: 'Visuals' })).toBeInTheDocument()
    expect(
      screen.getByRole('complementary', { name: `${first.name} controls` }),
    ).toBeInTheDocument()
    expect(screen.queryByRole('dialog', { name: `${first.name} controls` })).not.toBeInTheDocument()
  })
})
