// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'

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
    setAudioPointer = vi.fn()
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
      matches: mobile && query.includes('max-width: 920px'),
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

  it('offers built-in presets and scales the reaction', () => {
    render(
      <VisualsView active context={null} rig={null} outputAnalyser={null} inputAnalyser={null} />,
    )
    const preset = screen.getByRole('combobox', { name: 'Preset' })
    expect(preset).toHaveTextContent('Balanced')
    const reaction = screen.getByRole('slider', { name: /Reaction/ })
    fireEvent.change(reaction, { target: { value: '0.5' } })
    const { sceneId, scenes } = useVisualsStore.getState()
    expect(scenes[sceneId]?.reaction).toBe(0.5)
    expect(preset).toHaveTextContent('Unsaved settings')
    expect(screen.queryByRole('button', { name: 'Delete' })).not.toBeInTheDocument()
  })

  it('searches and filters the list', async () => {
    stubMatchMedia(false)
    render(
      <VisualsView active context={null} rig={null} outputAnalyser={null} inputAnalyser={null} />,
    )
    await waitFor(() => expect(screen.getByText('WebGL2')).toBeInTheDocument())

    expect(screen.queryByText('Robert Leitl')).not.toBeInTheDocument()
    const search = screen.getByRole('searchbox', { name: 'Search visuals' })
    fireEvent.change(search, { target: { value: 'black hole' } })
    const nav = screen.getByRole('navigation', { name: 'Visuals' })
    expect(within(nav).getAllByRole('button')).toHaveLength(1)
    fireEvent.click(within(nav).getByRole('button', { name: 'Event Horizon' }))
    expect(useVisualsStore.getState().sceneId).toBe('event-horizon')

    fireEvent.change(search, { target: { value: 'zzz' } })
    expect(screen.getByText('No visuals match.')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Clear filters' }))
    expect(within(nav).getAllByRole('button')).toHaveLength(SCENES.length)
  })
})
