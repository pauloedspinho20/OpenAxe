// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, render, screen, fireEvent, waitFor } from '@testing-library/react'
import { Tone3000Browser } from './Tone3000Browser'
import { useTone3000Browser } from '../../tone3000/browserStore'

const libraryState = vi.hoisted(() => ({ entries: [] as unknown[] }))

vi.mock('../../tone3000/library', () => ({
  Tone3000Library: {
    refresh: vi.fn(),
    getBlob: vi.fn(),
    notifyLoaded: vi.fn(),
    remove: vi.fn(),
  },
  useTone3000Library: (sel: (s: { entries: unknown[] }) => unknown) => sel(libraryState),
}))

vi.mock('../../tone3000/client', () => ({
  apiSearchTones: vi.fn().mockResolvedValue({
    data: [
      {
        id: 1,
        title: 'Test Tone',
        url: 'https://example.com/1',
        images: ['img.png'],
        downloads_count: 5,
        format: 'wav',
        gear: 'amp',
        user: { name: 'Creator' },
        description: '',
        license: '',
        sizes: [],
        makes: [],
        tags: [],
        favorites_count: 0,
        models_count: 0,
        created_at: null,
      },
    ],
    total: 1,
    page: 1,
    pageSize: 25,
  }),
  apiListCreatedTones: vi.fn().mockResolvedValue({ data: [], total: 0, page: 1, pageSize: 25 }),
  apiListFavoritedTones: vi.fn().mockResolvedValue({ data: [], total: 0, page: 1, pageSize: 25 }),
  apiListModels: vi.fn().mockResolvedValue([]),
  apiDownloadModel: vi.fn(),
  apiGetTone: vi.fn(),
  apiGetUser: vi.fn(),
  apiFetch: vi.fn(),
  embedAudioWav: vi.fn(),
  apiFindSimilarModels: vi.fn().mockResolvedValue({ data: [] }),
}))

vi.mock('../../tone3000/picksLoader', () => ({
  loadPinnedShelf: vi.fn().mockResolvedValue([]),
  loadCreatorShelf: vi.fn(),
}))

vi.mock('../../tone3000/accountImport', () => ({ importAccountTones: vi.fn() }))

vi.mock('../../tone3000/importTone', async (original) => ({
  ...(await original<typeof import('../../tone3000/importTone')>()),
  ensureToneModel: vi.fn(),
}))

import { importAccountTones } from '../../tone3000/accountImport'
import { useTone3000Auth } from '../../tone3000/authStore'
import * as client from '../../tone3000/client'
import { ensureToneModel } from '../../tone3000/importTone'
import * as picksLoader from '../../tone3000/picksLoader'

function setTarget() {
  useTone3000Browser.setState({
    open: true,
    target: { blockId: 'b1', slot: 'model', gear: 'amp' },
    pick: null,
    previewGear: null,
  })
}

describe('components/Tone3000Browser', () => {
  const originalMatchMedia = window.matchMedia

  beforeEach(() => {
    vi.clearAllMocks()
    libraryState.entries = []
    // One curated amp shelf (2dor) returns a tone; the others are empty/hidden.
    vi.mocked(picksLoader.loadPinnedShelf).mockResolvedValue([])
    vi.mocked(picksLoader.loadCreatorShelf).mockImplementation(async (username) =>
      username === '2dor'
        ? (((await client.apiSearchTones()) as { data: unknown[] }).data as never)
        : [],
    )
    vi.mocked(client.apiSearchTones).mockClear()
    setTarget()
  })

  afterEach(() => {
    Object.defineProperty(window, 'matchMedia', {
      configurable: true,
      writable: true,
      value: originalMatchMedia,
    })
    vi.clearAllMocks()
  })

  it('renders the four scope tabs', () => {
    render(<Tone3000Browser target={null} context={null} />)
    expect(screen.getByRole('button', { name: 'ALL' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /LIBRARY/ })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'FAVORITES' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /MY MODELS/ })).toBeInTheDocument()
  })

  it('searches for what was asked, and hands the chosen capture back', async () => {
    const onPick = vi.fn()
    const cached = {
      id: 'tone3000:model:5',
      kind: 'model',
      sourceUrl: 'https://example.com/1',
      name: 'Test file',
      creator: 'sam',
      toneTitle: 'Test Tone',
      importedAt: 1,
    }
    libraryState.entries = [cached]
    useTone3000Browser.getState().openPicker({ slot: 'model', gear: 'amp', query: '5150', onPick })
    render(<Tone3000Browser target={null} context={null} />)
    fireEvent.click(await screen.findByRole('button', { name: 'USE' }))
    expect(client.apiSearchTones).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ query: '5150', gears: ['amp'], sort: 'best-match' }),
    )
    expect(picksLoader.loadCreatorShelf).not.toHaveBeenCalled()
    await waitFor(() => expect(onPick).toHaveBeenCalledExactlyOnceWith(cached))
    expect(useTone3000Browser.getState()).toMatchObject({ open: false, pick: null })
  })

  it.each(['the list', 'the details'])(
    'drops a capture used from %s when the catalog was closed before it was downloaded',
    async (from) => {
      let finish = () => {}
      vi.mocked(client.apiListModels).mockResolvedValue({
        data: [{ id: 5, name: 'File 5', architecture_version: '2', model_url: '/m/5' }],
      } as never)
      vi.mocked(ensureToneModel).mockImplementationOnce(
        () => new Promise((resolve) => (finish = () => resolve({ id: 'late' } as never))),
      )
      const onPick = vi.fn()
      const ask = { slot: 'model', gear: 'amp', query: '5150' } as const
      useTone3000Browser.getState().openPicker({ ...ask, onPick })
      render(<Tone3000Browser target={null} context={null} />)
      if (from === 'the details') {
        fireEvent.click(await screen.findByText('Test Tone'))
        fireEvent.click(await screen.findByRole('button', { name: 'Use File 5' }))
      } else {
        fireEvent.click(await screen.findByRole('button', { name: 'USE' }))
      }
      await waitFor(() => expect(ensureToneModel).toHaveBeenCalled())

      const next = { ...ask, onPick: vi.fn() }
      act(() => {
        useTone3000Browser.getState().closeBrowser()
        useTone3000Browser.getState().openPicker(next)
      })
      await act(async () => finish())
      expect(onPick).not.toHaveBeenCalled()
      expect(next.onPick).not.toHaveBeenCalled()
      expect(useTone3000Browser.getState()).toMatchObject({ open: true, pick: next })
    },
  )

  it('shows an account import over the dialog, and keeps what was downloaded on Cancel', async () => {
    const before = useTone3000Auth.getState()
    useTone3000Auth.setState({ status: 'connected' })
    vi.mocked(importAccountTones).mockImplementation(({ onProgress, signal }) => {
      onProgress?.({
        currentTone: 2,
        totalTones: 4,
        toneId: 7,
        toneTitle: 'Plexi',
        status: 'downloading',
        file: { current: 2, total: 2 },
      })
      return new Promise((resolve) =>
        signal!.addEventListener('abort', () =>
          resolve({ tones: 4, ok: 1, skipped: 2, failed: 0, errors: [] }),
        ),
      )
    })
    render(<Tone3000Browser target={null} context={null} />)
    fireEvent.click(screen.getByRole('button', { name: /LIBRARY/ }))
    fireEvent.click(screen.getByRole('button', { name: 'IMPORT FROM TONE3000' }))
    expect(await screen.findByText('Downloading Plexi')).toBeInTheDocument()
    expect(screen.getByText('Tone 2 of 4, file 2 of 2')).toBeInTheDocument()
    expect(screen.getByRole('progressbar')).toHaveAttribute('aria-valuenow', '38')
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
    expect(
      await screen.findByText('Import stopped: 1 downloaded, 2 already cached.'),
    ).toBeInTheDocument()
    useTone3000Auth.setState(before, true)
  })

  it('opens on the curated Picked by OpenAxe shelves without a trending search', async () => {
    render(<Tone3000Browser target={null} context={null} />)
    expect(await screen.findByText('Test Tone')).toBeInTheDocument()
    expect(screen.getByText(/Picked by OpenAxe/)).toBeInTheDocument()
    expect(picksLoader.loadCreatorShelf).toHaveBeenCalledWith('2dor', 'amp')
    expect(screen.getByRole('button', { name: /browse full catalog/i })).toBeInTheDocument()
  })

  it('"Browse full catalog" leaves the shelves for the normal search results', async () => {
    render(<Tone3000Browser target={null} context={null} />)
    await screen.findByText('Test Tone')
    vi.mocked(client.apiSearchTones).mockClear()
    fireEvent.click(screen.getByRole('button', { name: /browse full catalog/i }))
    await waitFor(() => expect(client.apiSearchTones).toHaveBeenCalled())
    expect(await screen.findByText('Test Tone')).toBeInTheDocument()
    expect(screen.queryByText(/Picked by OpenAxe/)).not.toBeInTheDocument()
  })

  it('typing a query leaves the shelves immediately and searches', async () => {
    render(<Tone3000Browser target={null} context={null} />)
    await screen.findByText('Test Tone')
    vi.mocked(client.apiSearchTones).mockClear()
    fireEvent.change(screen.getByPlaceholderText('Search tones'), { target: { value: 'plexi' } })
    expect(screen.queryByText(/Picked by OpenAxe/)).not.toBeInTheDocument()
    await waitFor(() =>
      expect(client.apiSearchTones).toHaveBeenCalledWith(
        expect.objectContaining({ query: 'plexi' }),
      ),
    )
  })

  it('a brand chip runs a text query, not a makes filter', async () => {
    render(<Tone3000Browser target={null} context={null} />)
    await screen.findByText('Test Tone')
    vi.mocked(client.apiSearchTones).mockClear()
    fireEvent.click(screen.getByRole('button', { name: 'Marshall' }))
    await waitFor(() => expect(client.apiSearchTones).toHaveBeenCalled())
    const params = vi.mocked(client.apiSearchTones).mock.calls.at(-1)?.[0]
    expect(params).toMatchObject({ query: 'Marshall' })
    expect(params).not.toHaveProperty('makes')
  })

  it('"See all" filters by that creator and ← Picks returns to the shelves', async () => {
    render(<Tone3000Browser target={null} context={null} />)
    await screen.findByText('Test Tone')
    vi.mocked(client.apiSearchTones).mockClear()
    fireEvent.click(screen.getByRole('button', { name: /See all tones from 2dor/ }))
    await waitFor(() =>
      expect(client.apiSearchTones).toHaveBeenCalledWith(
        expect.objectContaining({ creators: ['2dor'] }),
      ),
    )
    expect(screen.getByText(/Creator: 2dor/)).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: /← Picks/ }))
    expect(await screen.findByText(/Picked by OpenAxe/)).toBeInTheDocument()
  })

  it('shows the connect prompt when a shelf reports Not authenticated', async () => {
    vi.mocked(picksLoader.loadCreatorShelf).mockRejectedValue(new Error('Not authenticated'))
    render(<Tone3000Browser target={null} context={null} />)
    expect(await screen.findByRole('button', { name: 'Connect Tone3000' })).toBeInTheDocument()
  })

  it('shows the official TONE3000 logo linking to tone3000.com in the footer', () => {
    render(<Tone3000Browser target={null} context={null} />)
    const link = screen.getByRole('link', { name: /TONE3000/ })
    expect(link).toHaveAttribute('href', 'https://www.tone3000.com')
    expect(link.querySelector('img')).toHaveAttribute('alt', 'TONE3000')
  })

  it('an empty library explains itself and links back to the picks', async () => {
    render(<Tone3000Browser target={null} context={null} />)
    fireEvent.click(screen.getByRole('button', { name: /^LIBRARY/ }))
    expect(screen.getByText('Your library is empty')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Browse Picked by OpenAxe' }))
    expect(await screen.findByText(/Picked by OpenAxe/)).toBeInTheDocument()
  })

  it('has no format filter: the block type decides what is searched', async () => {
    render(<Tone3000Browser target={null} context={null} />)
    await screen.findByText('Test Tone')
    expect(screen.queryByRole('combobox', { name: 'Format' })).not.toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: /browse full catalog/i }))
    await waitFor(() => expect(client.apiSearchTones).toHaveBeenCalled())
    const params = vi.mocked(client.apiSearchTones).mock.calls.at(-1)?.[0]
    expect(params).toMatchObject({ gears: ['amp'] })
    expect(params).not.toHaveProperty('format')
  })

  it('does not show the view-mode toggle on the picks view, only on results', async () => {
    render(<Tone3000Browser target={null} context={null} />)
    await screen.findByText('Test Tone')
    expect(screen.queryByRole('button', { name: 'Card view' })).not.toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: /browse full catalog/i }))
    expect(await screen.findByRole('button', { name: 'Card view' })).toBeInTheDocument()
  })

  describe('the catalog of everything', () => {
    const entry = (id: string, kind: string, gear: string) => ({
      id,
      kind,
      name: id,
      creator: 'c',
      sourceUrl: `https://example.com/${id}`,
      toneTitle: id,
      imageUrl: null,
      importedAt: 1,
      model: null,
      tone: { id, title: id, gear, format: kind === 'ir' ? 'ir' : 'nam', user: { username: 'c' } },
    })
    const choose = (option: string) => {
      fireEvent.click(screen.getByRole('combobox', { name: 'Type' }))
      fireEvent.click(screen.getByRole('option', { name: option }))
    }

    it('searches every type, and can be narrowed to one', async () => {
      useTone3000Browser.getState().openPreview('all')
      render(<Tone3000Browser target={null} context={null} />)
      expect(screen.getByRole('dialog', { name: 'TONE3000 CATALOG' })).toBeInTheDocument()
      expect(await screen.findByText('Test Tone')).toBeInTheDocument()
      const gears = () => vi.mocked(client.apiSearchTones).mock.calls.map(([p]) => p?.gears)
      expect(gears()).toEqual([undefined, ['cab']])

      vi.mocked(client.apiSearchTones).mockClear()
      choose('Pedals')
      await waitFor(() => expect(gears()).toEqual([['pedal']]))
    })

    it('lists models and IRs together in the library', () => {
      libraryState.entries = [entry('Plexi', 'model', 'amp'), entry('V30', 'ir', 'cab')]
      useTone3000Browser.getState().openPreview('all')
      render(<Tone3000Browser target={null} context={null} />)
      fireEvent.click(screen.getByRole('button', { name: 'LIBRARY (2)' }))
      expect(screen.getByText('Plexi')).toBeInTheDocument()
      expect(screen.getByText('V30')).toBeInTheDocument()
      choose('Cab IRs')
      expect(screen.queryByText('Plexi')).toBeNull()
      expect(screen.getByText('V30')).toBeInTheDocument()
    })
  })

  it('fetches favorited tones when the FAVORITES tab is selected', async () => {
    render(<Tone3000Browser target={null} context={null} />)
    await screen.findByText('Test Tone')
    fireEvent.click(screen.getByRole('button', { name: 'FAVORITES' }))
    await waitFor(() => expect(client.apiListFavoritedTones).toHaveBeenCalled())
  })

  it('collapses browse filters behind a Filters toggle on mobile viewports', async () => {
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

    render(<Tone3000Browser target={null} context={null} />)
    fireEvent.click(await screen.findByRole('button', { name: /browse full catalog/i }))
    expect(await screen.findByText('Test Tone')).toBeInTheDocument()

    const toggleBtn = screen.getByRole('button', { name: 'Filters' })
    expect(toggleBtn).toHaveAttribute('aria-expanded', 'false')
    expect(screen.queryByRole('combobox', { name: 'Sort' })).not.toBeInTheDocument()

    fireEvent.click(toggleBtn)
    expect(toggleBtn).toHaveAttribute('aria-expanded', 'true')
    expect(screen.getByRole('combobox', { name: 'Sort' })).toBeInTheDocument()
  })

  it('layers the fullscreen catalog above mobile bottom chrome and avoids spurious LIBRARY badges', async () => {
    vi.mocked(client.apiSearchTones).mockResolvedValueOnce({
      data: [
        {
          id: 2,
          title: 'Imageless Amp',
          url: 'https://example.com/2',
          images: [],
          downloads_count: 12,
          format: 'nam',
          gear: 'amp-cab',
          user: { id: 1, username: 'Builder', name: 'Builder' },
          description: '',
          license: 'CC0',
          sizes: [],
          makes: [],
          tags: [],
          favorites_count: 0,
          models_count: 1,
          created_at: null,
        },
      ],
      total: 1,
      page: 1,
      pageSize: 25,
    } as never)

    render(<Tone3000Browser target={null} context={null} />)
    expect(await screen.findByText('Imageless Amp')).toBeInTheDocument()
    expect(screen.queryByText('LIBRARY')).not.toBeInTheDocument()

    const dialog = screen.getByRole('dialog', { name: /TONE3000 CATALOG/ })
    expect(Number(dialog.style.getPropertyValue('--dialog-z'))).toBeGreaterThanOrEqual(300)
  })

  it('shows LOADED on the tone the target block is playing', async () => {
    libraryState.entries = [
      { id: 'lib-1', kind: 'model', name: 'Capture A', sourceUrl: 'https://example.com/1' },
    ]
    const target = {
      loadModel: vi.fn(),
      loadIR: vi.fn(),
      getLoaded: () => ({ id: 'lib-1', name: 'Capture A' }),
    }
    render(<Tone3000Browser target={target} context={null} />)
    await screen.findByText('Test Tone')
    const loaded = screen.getByRole('button', { name: 'LOADED' })
    expect(loaded).toHaveAttribute('title', 'Loaded in the active block')
  })

  it('shows LOAD when the block plays another tone', async () => {
    libraryState.entries = [
      { id: 'lib-1', kind: 'model', name: 'Capture A', sourceUrl: 'https://example.com/1' },
      { id: 'lib-9', kind: 'model', name: 'Other', sourceUrl: 'https://example.com/9' },
    ]
    const target = {
      loadModel: vi.fn(),
      loadIR: vi.fn(),
      getLoaded: () => ({ id: 'lib-9', name: 'Other' }),
    }
    render(<Tone3000Browser target={target} context={null} />)
    await screen.findByText('Test Tone')
    expect(screen.getByRole('button', { name: 'LOAD' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'LOADED' })).not.toBeInTheDocument()
  })

  it('shows Search by Audio button for NAM model slots and hides it for cab IRs', async () => {
    const { rerender } = render(<Tone3000Browser target={null} context={null} />)
    await screen.findByText('Test Tone')
    expect(screen.getByRole('button', { name: /Search by Audio/i })).toBeInTheDocument()

    useTone3000Browser.setState({
      open: true,
      target: { blockId: 'b2', slot: 'ir', gear: 'cab' },
    })
    rerender(<Tone3000Browser target={null} context={null} />)
    expect(screen.queryByRole('button', { name: /Search by Audio/i })).not.toBeInTheDocument()
  })

  it('uploads a WAV clip via Tone2Vec and renders similarity-ranked tone cards', async () => {
    const { encodeWavF32 } = await import('../../capture/wavCodec')
    const samples = new Float32Array(48000 * 3)
    for (let i = 0; i < samples.length; i++) {
      samples[i] = 0.4 * Math.sin((2 * Math.PI * 220 * i) / 48000)
    }
    const wavBlob = encodeWavF32(samples, 48000)
    const wavFile = new File([wavBlob], 'my-riff.wav', { type: 'audio/wav' })

    const embedding = Array.from({ length: 128 }, () => 0.1)
    vi.mocked(client.embedAudioWav).mockResolvedValueOnce(embedding)
    vi.mocked(client.apiFindSimilarModels).mockResolvedValueOnce({
      data: [
        {
          similarity: 0.934,
          model: {
            id: 201,
            name: 'JCM800 Crunch',
            size: 'standard',
            architecture_version: '2',
            model_url: 'https://example.com/m/201',
            created_at: '',
            updated_at: '',
            user_id: 'u1',
            tone_id: 20,
          },
          tone: {
            id: 20,
            user_id: 'u1',
            user: {
              id: 'u1',
              username: 'ampguru',
              avatar_url: null,
              url: 'https://example.com/u1',
            },
            title: 'JCM800 Studio',
            description: null,
            gear: 'amp',
            images: ['https://example.com/20.png'],
            is_public: true,
            links: null,
            format: 'nam',
            license: 'CC0',
            sizes: ['standard'],
            makes: [],
            tags: [],
            models_count: 1,
            downloads_count: 42,
            favorites_count: 10,
            url: 'https://example.com/t/20',
          },
        },
      ],
    })

    render(<Tone3000Browser target={null} context={null} />)
    await screen.findByText('Test Tone')

    fireEvent.click(screen.getByRole('button', { name: /Search by Audio/i }))
    expect(screen.getByText(/Search by Audio · Tone2Vec/i)).toBeInTheDocument()

    const fileInput = screen.getByLabelText('Choose audio file')
    fireEvent.change(fileInput, { target: { files: [wavFile] } })

    const matchBtn = await screen.findByRole('button', { name: /Find matching tones/i })
    fireEvent.click(matchBtn)

    expect(await screen.findByText('JCM800 Studio')).toBeInTheDocument()
    expect(screen.getByText('93% MATCH')).toBeInTheDocument()
    expect(screen.getByText(/Audio match: my-riff\.wav/)).toBeInTheDocument()
    expect(client.apiFindSimilarModels).toHaveBeenCalledWith(
      expect.objectContaining({ embedding, gear: ['amp'] }),
      expect.any(AbortSignal),
    )

    // Clearing the audio search returns to the curated picks
    fireEvent.click(screen.getByRole('button', { name: 'Clear audio search' }))
    expect(await screen.findByText(/Picked by OpenAxe/)).toBeInTheDocument()
  })

  it('opens Search by Audio pre-seeded with a clip and optional DI track', async () => {
    const samples = new Float32Array(48000 * 3)
    for (let i = 0; i < samples.length; i++) {
      samples[i] = 0.3 * Math.sin((2 * Math.PI * 330 * i) / 48000)
    }
    useTone3000Browser.getState().openAudioSearch(
      {
        name: 'my-capture.wav',
        audio: { samples, sampleRate: 48000, durationSec: 3 },
        di: { samples, sampleRate: 48000, durationSec: 3 },
      },
      'amp',
    )

    render(<Tone3000Browser target={null} context={null} />)
    expect(await screen.findByText('my-capture.wav')).toBeInTheDocument()
    expect(screen.getByText(/DI track attached/)).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /Find matching tones/i })).toBeInTheDocument()
  })
})
