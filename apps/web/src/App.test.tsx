// @vitest-environment jsdom
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import App from './App'
import { useMediaStore } from './media/mediaStore'
import { resetViewHistoryForTests, useViewHistoryStore } from './state/viewHistoryStore'

describe('App', () => {
  const originalMatchMedia = window.matchMedia

  // The app loads the media views when one is first opened. Transforming them can
  // take longer than a test may on a busy CI machine, so load them beforehand.
  beforeAll(async () => {
    await import('./media/MediaCenter')
  }, 60_000)

  beforeEach(() => {
    // An unread library keeps the empty screens: a loaded one opens a song by itself.
    useMediaStore.setState({ loadLibrary: async () => {} })
    resetViewHistoryForTests()
  })

  afterEach(() => {
    Object.defineProperty(window, 'matchMedia', {
      configurable: true,
      writable: true,
      value: originalMatchMedia,
    })
    resetViewHistoryForTests()
  })

  it('gates the app behind a power-on overlay, with the routing grid mounted underneath', () => {
    render(<App />)
    expect(screen.getAllByRole('img', { name: 'OpenAxe' }).length).toBeGreaterThan(0)
    expect(screen.getByRole('dialog', { name: 'Power on' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'POWER ON' })).toBeInTheDocument()
    // The grid stays mounted (just visually covered) so it's ready the instant the gate clears.
    expect(screen.getByText('INPUT')).toBeInTheDocument()
    expect(screen.getByText('OUTPUT')).toBeInTheDocument()
  })

  it('switches between RIG and TABS/THEORY/PLAYER views via the shared header without a dialog wrapper', async () => {
    render(<App />)
    const nav = screen.getByRole('navigation', { name: 'Views' })
    const rigBtn = screen.getByRole('button', { name: 'RIG' })
    const theoryBtn = screen.getByRole('button', { name: 'THEORY' })
    const tabsBtn = screen.getByRole('button', { name: 'TABS' })
    const playerBtn = screen.getByRole('button', { name: 'PLAYER' })
    expect(nav).toContainElement(rigBtn)
    expect(nav).toContainElement(theoryBtn)
    expect(nav).toContainElement(tabsBtn)
    expect(nav).toContainElement(playerBtn)
    expect(rigBtn).toHaveAttribute('aria-current', 'page')
    expect(tabsBtn).not.toHaveAttribute('aria-current')
    expect(screen.getByRole('button', { name: 'Undo' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Redo' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Help & interactive tours' })).toBeInTheDocument()

    fireEvent.click(tabsBtn)

    expect(tabsBtn).toHaveAttribute('aria-current', 'page')
    expect(rigBtn).not.toHaveAttribute('aria-current')
    // The media views load when one is first opened.
    await waitFor(
      () => expect(screen.getByText('Practice with interactive tabs')).toBeInTheDocument(),
      { timeout: 8000 },
    )
    expect(screen.queryByRole('dialog', { name: 'Media Center' })).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Undo' })).toBeDisabled()
    expect(screen.getByRole('button', { name: 'Redo' })).toBeDisabled()

    fireEvent.click(playerBtn)
    expect(playerBtn).toHaveAttribute('aria-current', 'page')
    expect(screen.getByText('Practice with backing tracks')).toBeInTheDocument()

    fireEvent.click(theoryBtn)
    expect(theoryBtn).toHaveAttribute('aria-current', 'page')
    const theoryGroup = screen.getByRole('radiogroup', { name: 'Theory mode' })
    expect(theoryGroup).toBeInTheDocument()
    const mediaPane = theoryGroup.closest('[tabindex="-1"]')

    const rigGridInput = screen.getByText('INPUT')
    const rigPane = rigGridInput.closest('[tabindex="-1"]')
    expect(rigPane).toHaveAttribute('aria-hidden', 'true')

    fireEvent.click(rigBtn)

    expect(rigBtn).toHaveAttribute('aria-current', 'page')
    expect(rigPane).not.toHaveAttribute('aria-hidden')
    expect(screen.getByRole('button', { name: 'Undo' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Redo' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Help & interactive tours' })).toBeInTheDocument()
    expect(mediaPane).toHaveAttribute('aria-hidden', 'true')
  })

  it('routes shared header Undo/Redo buttons to the active view history controller', () => {
    render(<App />)
    const rigBtn = screen.getByRole('button', { name: 'RIG' })
    const tabsBtn = screen.getByRole('button', { name: 'TABS' })
    const undoBtn = screen.getByRole('button', { name: 'Undo' })
    const redoBtn = screen.getByRole('button', { name: 'Redo' })

    expect(undoBtn.getAttribute('title')).toMatch(/^Undo rig change \(/)
    expect(redoBtn.getAttribute('title')).toMatch(/^Redo rig change \(/)

    const tabsUndo = vi.fn()
    const tabsRedo = vi.fn()
    act(() => {
      useViewHistoryStore.getState().register('tabs', {
        id: Symbol('tabs-test'),
        label: 'tab edit',
        canUndo: true,
        canRedo: true,
        undo: tabsUndo,
        redo: tabsRedo,
      })
    })

    fireEvent.click(tabsBtn)

    expect(undoBtn).toBeEnabled()
    expect(redoBtn).toBeEnabled()
    expect(undoBtn.getAttribute('title')).toMatch(/^Undo tab edit \(/)
    expect(redoBtn.getAttribute('title')).toMatch(/^Redo tab edit \(/)

    fireEvent.click(undoBtn)
    fireEvent.click(redoBtn)
    expect(tabsUndo).toHaveBeenCalledOnce()
    expect(tabsRedo).toHaveBeenCalledOnce()

    fireEvent.click(rigBtn)
    expect(undoBtn.getAttribute('title')).toMatch(/^Undo rig change \(/)
    fireEvent.click(undoBtn)
    expect(tabsUndo).toHaveBeenCalledOnce()
  })

  it('renders mobile bottom tab bar and tools sheet on mobile viewports', () => {
    Object.defineProperty(window, 'matchMedia', {
      configurable: true,
      writable: true,
      value: vi.fn((query: string) => ({
        matches: query.includes('max-width: 920px'),
        media: query,
        onchange: null,
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
        addListener: vi.fn(),
        removeListener: vi.fn(),
        dispatchEvent: () => true,
      })),
    })

    render(<App />)

    const nav = screen.getByRole('navigation', { name: 'Views' })
    expect(nav).toHaveAttribute('data-testid', 'mobile-tab-bar')

    const rigBtn = screen.getByRole('button', { name: 'RIG' })
    const theoryBtn = screen.getByRole('button', { name: 'THEORY' })
    const tabsBtn = screen.getByRole('button', { name: 'TABS' })
    const playerBtn = screen.getByRole('button', { name: 'PLAYER' })
    const visualsBtn = screen.getByRole('button', { name: 'VISUALS' })
    expect(nav).toContainElement(rigBtn)
    expect(nav).toContainElement(theoryBtn)
    expect(nav).toContainElement(tabsBtn)
    expect(nav).toContainElement(playerBtn)
    expect(nav).toContainElement(visualsBtn)
    expect(rigBtn).toHaveAttribute('aria-current', 'page')

    fireEvent.click(theoryBtn)
    expect(theoryBtn).toHaveAttribute('aria-current', 'page')
    fireEvent.click(tabsBtn)
    expect(tabsBtn).toHaveAttribute('aria-current', 'page')
    fireEvent.click(playerBtn)
    expect(playerBtn).toHaveAttribute('aria-current', 'page')
    fireEvent.click(visualsBtn)
    expect(visualsBtn).toHaveAttribute('aria-current', 'page')
    fireEvent.click(rigBtn)
    expect(rigBtn).toHaveAttribute('aria-current', 'page')

    const header = screen.getByRole('banner')
    const tempoGroup = screen.getByRole('group', { name: 'Tempo' })
    const metroBtn = screen.getByRole('button', { name: 'Metro' })
    expect(header).toContainElement(tempoGroup)
    expect(header).toContainElement(metroBtn)

    fireEvent.click(screen.getByRole('button', { name: 'Tools & settings' }))
    const toolsSheet = screen.getByRole('dialog', { name: 'Tools & settings' })
    expect(toolsSheet).toBeInTheDocument()
    expect(toolsSheet).toContainElement(screen.getByRole('switch', { name: 'Theme' }))
    expect(toolsSheet).toContainElement(screen.getByRole('button', { name: 'Settings' }))
    expect(toolsSheet).toContainElement(screen.getByRole('button', { name: 'MIDI' }))
    expect(toolsSheet).toContainElement(screen.getByRole('button', { name: 'Help & Tours' }))
    expect(toolsSheet).not.toContainElement(tempoGroup)
  })
})
