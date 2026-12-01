// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'

import { MediaCenter } from './MediaCenter'
import { useMediaStore } from './mediaStore'

function stubMatchMedia(mobile: boolean) {
  Object.defineProperty(window, 'matchMedia', {
    configurable: true,
    writable: true,
    value: vi.fn((query: string) => ({
      matches: mobile && (query.includes('max-width: 720px') || query.includes('max-width: 920px')),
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

describe('MediaCenter', () => {
  const originalMatchMedia = window.matchMedia

  beforeEach(() => {
    useMediaStore.setState({
      items: [],
      activeId: null,
      setLists: [],
      activeSet: null,
      error: null,
      notice: null,
    })
  })

  afterEach(() => {
    cleanup()
    Object.defineProperty(window, 'matchMedia', {
      configurable: true,
      writable: true,
      value: originalMatchMedia,
    })
    useMediaStore.setState({
      items: [],
      activeId: null,
      setLists: [],
      activeSet: null,
      error: null,
      notice: null,
    })
  })

  it('renders mobile empty card, hides Import folder, and opens New song form on narrow viewports', () => {
    stubMatchMedia(true)
    render(<MediaCenter />)

    expect(screen.queryByRole('button', { name: 'Import folder' })).not.toBeInTheDocument()
    expect(screen.getAllByRole('button', { name: 'Import files' }).length).toBeGreaterThanOrEqual(1)

    const newSongBtn = screen.getByRole('button', { name: 'New tab song' })
    expect(newSongBtn).toBeInTheDocument()
    fireEvent.click(newSongBtn)

    expect(screen.getByRole('form', { name: 'New song' })).toBeInTheDocument()
  })

  it('renders Import folder and desktop empty state on desktop viewports', () => {
    stubMatchMedia(false)
    render(<MediaCenter />)

    expect(screen.getByRole('button', { name: 'Import folder' })).toBeInTheDocument()
    expect(screen.getByText('Practice with backing tracks and tabs')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'New tab song' })).not.toBeInTheDocument()
  })
})
