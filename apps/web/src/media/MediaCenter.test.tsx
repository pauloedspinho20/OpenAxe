// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'

import { MediaCenter } from './MediaCenter'
import { DEFAULT_PRACTICE, type MediaItem, type MediaKind } from './mediaDb'
import { useMediaStore } from './mediaStore'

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

function mediaItem(id: string, kind: MediaKind, addedAt: number): MediaItem {
  return {
    id,
    kind,
    name: id,
    artist: '',
    fileName: `${id}.${kind === 'audio' ? 'mp3' : 'gp'}`,
    mime: '',
    size: 0,
    addedAt,
    duration: 0,
    peaks: [],
    practice: { ...DEFAULT_PRACTICE },
    markers: [],
  }
}

describe('MediaCenter', () => {
  const originalMatchMedia = window.matchMedia
  const { open, importFiles } = useMediaStore.getState()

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
    localStorage.clear()
    useMediaStore.setState({ open, importFiles, libraryLoaded: false })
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
    render(<MediaCenter view="tabs" />)

    expect(screen.queryByRole('button', { name: 'Import folder' })).not.toBeInTheDocument()
    expect(screen.getAllByRole('button', { name: 'Import files' }).length).toBeGreaterThanOrEqual(1)

    const newSongBtns = screen.getAllByRole('button', { name: 'New tab song' })
    expect(newSongBtns.length).toBeGreaterThanOrEqual(1)
    fireEvent.click(newSongBtns[0]!)

    expect(screen.getByRole('form', { name: 'New song' })).toBeInTheDocument()
  })

  it('renders Import folder and desktop empty state for Tabs and Player on desktop viewports', () => {
    stubMatchMedia(false)
    const { rerender } = render(<MediaCenter view="tabs" />)

    expect(screen.getByRole('button', { name: 'Import folder' })).toBeInTheDocument()
    expect(screen.getByText('Practice with interactive tabs')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'New song' })).toBeInTheDocument()
    expect(screen.getByRole('tab', { name: 'Tabs' })).toBeInTheDocument()
    expect(screen.queryByRole('tablist', { name: 'Learn view' })).not.toBeInTheDocument()

    rerender(<MediaCenter view="player" />)
    expect(screen.getByText('Practice with backing tracks')).toBeInTheDocument()
    expect(screen.getByRole('tab', { name: 'Backing' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'New song' })).not.toBeInTheDocument()
  })

  it('renders Theory view directly without a sub-view tablist and switches to Tabs on Study', () => {
    stubMatchMedia(false)
    const onSelectView = vi.fn()
    render(<MediaCenter view="theory" onSelectView={onSelectView} />)

    expect(screen.queryByRole('tablist', { name: 'Learn view' })).not.toBeInTheDocument()
    expect(screen.getByRole('radiogroup', { name: 'Theory mode' })).toBeInTheDocument()
    expect(screen.getByText('A Minor pentatonic')).toBeInTheDocument()
    expect(screen.queryByRole('tab', { name: 'Generated' })).not.toBeInTheDocument()
    expect(screen.getByRole('searchbox', { name: 'Search library' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Import' })).not.toBeInTheDocument()

    fireEvent.click(screen.getByRole('radio', { name: 'Chords' }))
    expect(screen.getByRole('list', { name: 'Am7 voicings' })).toBeInTheDocument()
  })

  it('adds a YouTube URL in Player view and renders its iframe, speed stepper, and pitch notice', async () => {
    stubMatchMedia(false)
    render(<MediaCenter view="player" />)

    fireEvent.click(screen.getByRole('button', { name: 'Add URL' }))
    expect(screen.getByRole('form', { name: 'Add URL' })).toBeInTheDocument()

    fireEvent.change(screen.getByLabelText(/YouTube or Spotify URL/i), {
      target: { value: 'https://youtu.be/dQw4w9WgXcQ' },
    })
    fireEvent.change(screen.getByLabelText('Title (optional)'), {
      target: { value: 'Am Jam Track' },
    })
    fireEvent.click(screen.getByRole('button', { name: 'Add to library' }))

    const iframe = await screen.findByTitle('Am Jam Track')
    expect(iframe.tagName).toBe('IFRAME')
    expect(iframe.getAttribute('src')).toContain('https://www.youtube.com/embed/dQw4w9WgXcQ')
    expect(screen.getByRole('group', { name: 'Speed (pitch preserved)' })).toBeInTheDocument()
    expect(screen.getByText('Pitch: N/A (YouTube iframe)')).toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: 'Slower' }))
    expect(useMediaStore.getState().practice.speed).toBe(0.75)
  })

  it('adds a Spotify URL in Player view and renders its iframe with capability notice', async () => {
    stubMatchMedia(false)
    render(<MediaCenter view="player" />)

    fireEvent.click(screen.getByRole('button', { name: 'Add URL' }))
    fireEvent.change(screen.getByLabelText(/YouTube or Spotify URL/i), {
      target: { value: 'https://open.spotify.com/track/4uLU6hMCjMI75M1A2tKUQC' },
    })
    fireEvent.change(screen.getByLabelText('Title (optional)'), {
      target: { value: 'Funk Groove' },
    })
    fireEvent.click(screen.getByRole('button', { name: 'Add to library' }))

    const iframe = await screen.findByTitle('Funk Groove')
    expect(iframe.tagName).toBe('IFRAME')
    expect(iframe.getAttribute('src')).toContain(
      'https://open.spotify.com/embed/track/4uLU6hMCjMI75M1A2tKUQC',
    )
    expect(
      screen.getByText(/Speed and pitch shifting are unavailable for Spotify embeds/i),
    ).toBeInTheDocument()
  })

  it('renders the turntable visualizer (2D fallback in jsdom) above the compact waveform for local audio', () => {
    stubMatchMedia(false)
    useMediaStore.setState({
      items: [
        {
          id: 'track-1',
          kind: 'audio',
          name: 'Midnight Groove',
          artist: 'Studio Band',
          fileName: 'midnight.wav',
          mime: 'audio/wav',
          size: 1024,
          addedAt: 1,
          duration: 120,
          peaks: [0.2, -0.2, 0.5, -0.5],
          practice: { ...DEFAULT_PRACTICE, speed: 0.8, semitones: -2 },
          markers: [],
        },
      ],
      activeId: 'track-1',
      playing: true,
      position: 30,
      duration: 120,
      practice: { ...DEFAULT_PRACTICE, speed: 0.8, semitones: -2 },
    })

    render(<MediaCenter view="player" />)

    expect(
      screen.getByRole('img', { name: 'Turntable visualizer for Midnight Groove' }),
    ).toBeInTheDocument()
    expect(screen.getByText('Playing · 80% · -2 st')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '3D' })).toBeInTheDocument()
    const credit = screen.getByRole('link', { name: /Guillermo Rauch/i })
    expect(credit).toHaveAttribute('href', 'https://github.com/rauchg/vinyl')
    expect(screen.getByRole('group', { name: 'Waveform zoom' })).toBeInTheDocument()
  })

  it('closes mobile library overlay drawer when opening a tab from Theory on narrow viewports', () => {
    stubMatchMedia(true)
    const { rerender } = render(<MediaCenter view="theory" />)

    // Inline library starts open in Theory; transitioning into Tabs focusMode with
    // an open score on mobile must not pop open the full-screen overlay drawer.
    useMediaStore.setState({
      items: [
        {
          id: 'score-1',
          kind: 'score',
          name: 'A minor pentatonic',
          artist: '',
          fileName: 'a-minor-pentatonic.atex',
          mime: 'text/plain',
          size: 64,
          addedAt: 1,
          duration: 0,
          peaks: [],
          practice: { ...DEFAULT_PRACTICE },
          markers: [],
          tags: ['theory'],
        },
      ],
      activeId: 'score-1',
    })
    rerender(<MediaCenter view="tabs" />)

    expect(screen.queryByRole('button', { name: 'Close Library' })).not.toBeInTheDocument()
  })

  it('opens the last-opened item of the view instead of the empty screen', async () => {
    stubMatchMedia(false)
    localStorage.setItem('openaxe:media-last-opened', JSON.stringify({ audio: 'older' }))
    const openSpy = vi.fn(async () => {})
    useMediaStore.setState({
      libraryLoaded: true,
      items: [mediaItem('newer', 'audio', 2), mediaItem('older', 'audio', 1)],
      open: openSpy,
    })
    render(<MediaCenter view="player" />)
    await waitFor(() => expect(openSpy).toHaveBeenCalledWith('older'))
  })

  it('falls back to the first item of the view kind', async () => {
    stubMatchMedia(false)
    const openSpy = vi.fn(async () => {})
    useMediaStore.setState({
      libraryLoaded: true,
      items: [
        mediaItem('song', 'audio', 3),
        mediaItem('tab-old', 'score', 1),
        mediaItem('tab-new', 'score', 2),
      ],
      open: openSpy,
    })
    render(<MediaCenter view="tabs" />)
    await waitFor(() => expect(openSpy).toHaveBeenCalledWith('tab-new'))
    expect(openSpy).toHaveBeenCalledTimes(1)
  })

  it('creates and opens a blank song when the TABS library is empty', async () => {
    stubMatchMedia(false)
    const openSpy = vi.fn(async () => {})
    const blank = mediaItem('blank', 'score', 1)
    const importSpy = vi.fn(async (files: FileList | File[]) => {
      expect([...files][0]?.name).toBe('Untitled.atex')
      // The real import adds the item to the library before resolving.
      useMediaStore.setState({ items: [blank] })
      await Promise.resolve()
      return [blank]
    })
    useMediaStore.setState({ libraryLoaded: true, open: openSpy, importFiles: importSpy })
    render(<MediaCenter view="tabs" />)
    await waitFor(() => expect(openSpy).toHaveBeenCalledWith('blank'))
    expect(openSpy).toHaveBeenCalledTimes(1)
    expect(importSpy).toHaveBeenCalledTimes(1)
  })

  it('leaves an empty PLAYER library on its empty screen', () => {
    stubMatchMedia(false)
    const openSpy = vi.fn(async () => {})
    useMediaStore.setState({ libraryLoaded: true, open: openSpy })
    render(<MediaCenter view="player" />)
    expect(screen.getByText('Practice with backing tracks')).toBeInTheDocument()
    expect(openSpy).not.toHaveBeenCalled()
  })
})
