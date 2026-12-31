import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { toast } from '@openaxe/ui'
import { searchTone3000ForQuery } from '../../../ai/assetResolver'
import { clearAccountTones, useCaptureStore, type Wanted } from '../../../ai/captureStore'
import { setAiBackendsForTest, useAiRigStore } from '../../../ai/aiStore'
import type { RigAiBackend } from '../../../ai/backend'
import { useCaptureActivity } from '../../../capture/captureActivity'
import { applyPreset } from '../../../presets/apply'
import { listPresets, savePreset } from '../../../presets/presetStore'
import type { Preset } from '../../../presets/types'
import { useCurrentPresetStore } from '../../../state/currentPresetStore'
import { useSettingsStore } from '../../../state/settingsStore'
import { clearAssetCache } from '../../../settings/dataBundle'
import { listAccountTones } from '../../../tone3000/accountImport'
import { useTone3000Auth } from '../../../tone3000/authStore'
import { useTone3000Browser } from '../../../tone3000/browserStore'
import { apiDownloadModel, apiGetTone, apiListModels } from '../../../tone3000/client'
import { Tone3000Library, type Tone3000LibraryEntry } from '../../../tone3000/library'
import type { Tone, Tone3000Model } from '../../../tone3000/types'
import { AiRigDialog } from './AiRigDialog'

vi.mock('../../../presets/unsavedChanges', () => ({ hasUnsavedChanges: () => false }))
vi.mock('../../../ai/assetResolver', async (original) => ({
  ...(await original<typeof import('../../../ai/assetResolver')>()),
  searchTone3000ForQuery: vi.fn(),
}))
vi.mock('../../../tone3000/client', async (original) => ({
  ...(await original<typeof import('../../../tone3000/client')>()),
  apiListModels: vi.fn(),
  apiDownloadModel: vi.fn(),
  apiGetTone: vi.fn(),
}))
vi.mock('../../../tone3000/accountImport', () => ({ listAccountTones: vi.fn() }))
vi.mock('../../../presets/apply', () => ({
  applyPreset: vi.fn(async () => ({ missingAssets: [] })),
}))

/** Both are in the starter rig. */
const STARTER_GEAR = ['Ibanez TS9 Tube Screamer', 'Peavey 5150'] as const
const UNKNOWN_GEAR = ['Darkglass B7K', 'Zorblax 9'] as const

function createMockBackend([pedal, amp]: readonly [string, string] = STARTER_GEAR): RigAiBackend {
  return {
    kind: 'webllm',
    ensureLoaded: vi.fn(async (_id, onProgress) => {
      onProgress?.({ phase: 'gpu', progress: 1 })
    }),
    generate: vi.fn(async (_id, params) => ({
      blueprint: {
        name: params.previousBlueprint ? '5150 + Gate Refined' : '5150 Rhythm & Lead',
        tags: ['metal'],
        notes: 'Tight rhythm on Scene 1; delay and reverb on Scene 2.',
        blocks: [
          { id: 'ts', kind: 'pedal' as const, assetQuery: pedal },
          { id: 'amp', kind: 'amp-cab' as const, assetQuery: amp },
          { id: 'dly', kind: 'delay' as const, params: { model: 'digital', time: 400 } },
          { id: 'rev', kind: 'reverb' as const, params: { reverbAlgorithm: 'hall', wetLevel: 35 } },
        ],
        scenes: [
          { name: 'Rhythm', on: ['ts', 'amp'] },
          { name: 'Lead', on: ['ts', 'amp', 'dly', 'rev'], levelDb: 2.5 },
        ],
      },
      warnings: [],
    })),
    unload: vi.fn(async () => undefined),
    isCached: vi.fn(async () => false),
    clearCache: vi.fn(async () => undefined),
  }
}

const tone = (id: number, title: string, models_count = 1) =>
  ({
    id,
    title,
    url: `https://example.com/${id}`,
    license: 't3k',
    gear: 'pedal',
    format: 'nam',
    makes: [],
    tags: [],
    models_count,
    user: { username: 'sam' },
  }) as unknown as Tone

const model = (id: number, architecture_version: '1' | '2', size: string) =>
  ({ id, name: `File ${id}`, size, architecture_version, model_url: `/m/${id}` }) as Tone3000Model

const page = <T,>(data: T[]) => ({ data, page: 1, page_size: 50, total: 1, total_pages: 1 })

describe('AiRigDialog', () => {
  beforeEach(async () => {
    for (const entry of await Tone3000Library.list()) await Tone3000Library.remove(entry.id)
    vi.mocked(searchTone3000ForQuery).mockReset().mockResolvedValue([])
    vi.mocked(listAccountTones).mockReset().mockResolvedValue([])
    clearAccountTones()
    vi.mocked(apiListModels)
      .mockReset()
      .mockImplementation(async (id) => page([model(id * 10, '2', 'standard')]))
    vi.mocked(apiDownloadModel)
      .mockReset()
      .mockResolvedValue(new Blob(['{}']))
    vi.mocked(apiGetTone)
      .mockReset()
      .mockImplementation(async (id) => tone(id, `Tone ${id}`))
    useCaptureStore.setState({ searches: {}, downloads: {}, files: {}, getting: null })
    useSettingsStore.setState({ aiToneSearch: false })
    useTone3000Auth.setState({ status: 'anonymous', pendingFlow: false, error: null })
    useTone3000Browser.getState().closeBrowser()
    setAiBackendsForTest({ webllm: createMockBackend() })
    useCaptureActivity.setState({ training: false })
    useAiRigStore.setState({
      open: true,
      capabilities: { webgpu: true, builtinAi: false },
      tier: 'compact',
      cachedByTier: { compact: false, builtin: true },
      status: 'idle',
      activity: null,
      error: null,
      prompt: '',
      blueprint: null,
      compiled: null,
      warnings: [],
      assetOverrides: {},
    })
  })

  afterEach(() => {
    setAiBackendsForTest({ webllm: null, builtin: null })
    useCaptureActivity.setState({ training: false })
  })

  it('shows a clear message when WebGPU is unavailable', () => {
    useAiRigStore.setState({
      capabilities: { webgpu: false, builtinAi: false, reason: 'No WebGPU adapter' },
    })
    render(<AiRigDialog rig={null} context={null} />)
    expect(screen.getByText(/WebGPU is not available/i)).toBeInTheDocument()
    expect(screen.getByText(/No WebGPU adapter/i)).toBeInTheDocument()
  })

  it('generates a rig from an example prompt, switches preview scenes, and refines', async () => {
    render(<AiRigDialog rig={null} context={null} />)

    fireEvent.click(
      screen.getByRole('button', {
        name: 'Metal, 2 scenes',
      }),
    )
    expect(screen.getByRole('textbox')).toHaveValue(
      'Peavey 5150 with a tubescreamer for scene 1, and a delay and reverb for scene 2',
    )
    fireEvent.click(screen.getByRole('button', { name: 'Generate rig' }))

    await waitFor(() => {
      expect(screen.getByText('5150 Rhythm & Lead')).toBeInTheDocument()
    })

    const rig = within(screen.getByRole('group', { name: 'Generated rig' }))
    // One state at a time: the prompt is gone while the rig is reviewed.
    expect(screen.queryByRole('button', { name: 'Generate rig' })).not.toBeInTheDocument()
    expect(screen.getByText('2 captures needed')).toBeInTheDocument()
    expect(
      rig.getByRole('button', { name: 'Pedal, Ibanez TS9 Tube Screamer, on, needs a capture' }),
    ).toHaveAttribute('aria-pressed', 'true')
    expect(rig.getByRole('button', { name: 'Delay, off' })).toBeInTheDocument()
    expect(rig.getByRole('button', { name: 'Reverb, off' })).toBeInTheDocument()

    fireEvent.click(screen.getByRole('radio', { name: /2 Lead/ }))
    expect(rig.getByRole('button', { name: 'Delay, on' })).toBeInTheDocument()
    expect(rig.getByRole('button', { name: 'Reverb, on' })).toBeInTheDocument()

    // Refine the rig
    const refineInput = screen.getByRole('textbox', { name: 'Change something' })
    fireEvent.change(refineInput, { target: { value: 'make it tighter' } })
    fireEvent.click(screen.getByRole('button', { name: 'Refine' }))

    await waitFor(() => {
      expect(screen.getByText('5150 + Gate Refined')).toBeInTheDocument()
    })
  })

  it('covers the dialog while it works, and Cancel brings the prompt back', async () => {
    const backend = createMockBackend()
    backend.generate = vi.fn(
      (_id, { signal }) =>
        new Promise<never>((_, reject) =>
          signal!.addEventListener('abort', () => reject(new DOMException('', 'AbortError'))),
        ),
    )
    setAiBackendsForTest({ webllm: backend })
    useAiRigStore.setState({ prompt: 'Three-way bass' })
    render(<AiRigDialog rig={null} context={null} />)
    fireEvent.click(screen.getByRole('button', { name: 'Generate rig' }))

    const status = await screen.findByText('Reading your request')
    expect(status).toHaveAttribute('role', 'status')
    // Nothing measures the design, so no bar pretends to.
    expect(screen.queryByRole('progressbar')).not.toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
    await waitFor(() => expect(status).not.toBeInTheDocument())
    expect(screen.getByRole('textbox', { name: /Describe your guitar/i })).toHaveValue(
      'Three-way bass',
    )
  })

  const twoPaths = () => {
    const backend = createMockBackend()
    backend.generate = vi.fn(async () => ({
      blueprint: {
        name: 'Two paths',
        paths: [{ name: 'Clean' }, { name: 'Dirt' }],
        blocks: [
          { id: 'comp', kind: 'compressor' as const, path: 1, preset: 'bass-leveler' },
          { id: 'dly', kind: 'delay' as const, path: 2 },
        ],
        scenes: [
          { name: 'Both', on: ['comp', 'dly'] },
          { name: 'Clean', on: ['comp'], paths: [1] },
        ],
      },
      warnings: [],
    }))
    setAiBackendsForTest({ webllm: backend })
    return useAiRigStore.getState().generate('two paths')
  }

  it('draws parallel paths, and which of them a scene mutes', async () => {
    await twoPaths()
    render(<AiRigDialog rig={null} context={null} />)

    const rig = within(screen.getByRole('group', { name: 'Generated rig' }))
    expect(rig.getByText('1 Clean')).toBeInTheDocument()
    expect(rig.getByText('2 Dirt')).toBeInTheDocument()
    expect(rig.getByRole('button', { name: 'Delay, path 2, on' })).toBeInTheDocument()
    fireEvent.click(screen.getByRole('radio', { name: /2 Clean/ }))
    expect(rig.getByRole('button', { name: 'Comp, path 1, on' })).toBeInTheDocument()
    expect(rig.getByRole('button', { name: 'Delay, path 2, muted' })).toBeInTheDocument()
  })

  it('opens a block from the keyboard: the paths of a Mixer, the preset of an effect', async () => {
    await twoPaths()
    render(<AiRigDialog rig={null} context={null} />)
    const rig = within(screen.getByRole('group', { name: 'Generated rig' }))

    fireEvent.keyDown(rig.getByRole('button', { name: 'Mixer' }), { key: 'Enter' })
    const mixer = within(screen.getByRole('region', { name: 'Mixer settings' }))
    expect(mixer.getByRole('group', { name: 'Clean' })).toBeInTheDocument()
    expect(mixer.getByRole('group', { name: 'Dirt' })).toBeInTheDocument()

    fireEvent.keyDown(rig.getByRole('button', { name: /^Comp/ }), { key: ' ' })
    const comp = within(screen.getByRole('region', { name: 'Comp settings' }))
    expect(comp.getByLabelText('Block preset')).toHaveTextContent('Bass Leveler')
  })

  it('starts over without losing the rig', async () => {
    await twoPaths()
    render(<AiRigDialog rig={null} context={null} />)
    fireEvent.click(screen.getByRole('button', { name: 'Start over' }))
    expect(screen.getByRole('textbox', { name: /Describe your guitar/ })).toHaveValue('two paths')
    fireEvent.click(screen.getByRole('button', { name: 'Back to the rig' }))
    expect(screen.getByText('Two paths')).toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: 'Start over' }))
    setAiBackendsForTest({ webllm: createMockBackend() })
    fireEvent.click(screen.getByRole('button', { name: 'Generate rig' }))
    expect(await screen.findByText('5150 Rhythm & Lead')).toBeInTheDocument()
  })

  const review = async (gear?: readonly [string, string]) => {
    setAiBackendsForTest({ webllm: createMockBackend(gear) })
    await useAiRigStore.getState().generate('Peavey 5150')
    render(<AiRigDialog rig={null} context={null} />)
    return within(screen.getByRole('region', { name: 'Pedal settings' }))
  }

  it('asks once before it searches TONE3000 by itself, then sends only the gear names', async () => {
    useSettingsStore.setState({ aiToneSearch: null })
    await review(UNKNOWN_GEAR)
    expect(searchTone3000ForQuery).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: 'Search automatically' }))
    await waitFor(() => expect(searchTone3000ForQuery).toHaveBeenCalledTimes(2))
    expect(listAccountTones).toHaveBeenCalledExactlyOnceWith('all')
    expect(vi.mocked(searchTone3000ForQuery).mock.calls).toEqual([
      ['pedal', 'Darkglass B7K'],
      ['amp-cab', 'Zorblax 9'],
    ])
    expect(screen.queryByRole('button', { name: 'Search automatically' })).not.toBeInTheDocument()
    expect(useSettingsStore.getState().aiToneSearch).toBe(true)
  })

  it('takes a match from the user’s TONE3000 lists without searching the catalog for it', async () => {
    useSettingsStore.setState({ aiToneSearch: true })
    vi.mocked(listAccountTones).mockResolvedValue([tone(7, 'My Darkglass B7K')])
    const pedal = await review(UNKNOWN_GEAR)
    expect(await pedal.findByText(/Your TONE3000 account/)).toBeInTheDocument()
    await waitFor(() => expect(searchTone3000ForQuery).toHaveBeenCalledTimes(1))
    expect(searchTone3000ForQuery).toHaveBeenCalledWith('amp-cab', 'Zorblax 9')
    fireEvent.click(pedal.getByRole('button', { name: 'Use: My Darkglass B7K' }))
    expect(await pedal.findByText('Using My Darkglass B7K')).toBeInTheDocument()
  })

  it('searches the catalog when only the lists of the account fail', async () => {
    useSettingsStore.setState({ aiToneSearch: true })
    vi.mocked(listAccountTones).mockRejectedValue(new Error('API 500 on /tones'))
    await review(UNKNOWN_GEAR)
    await waitFor(() => expect(searchTone3000ForQuery).toHaveBeenCalledTimes(2))
    expect(listAccountTones).toHaveBeenCalledTimes(1)
  })

  it('forgets the lists when TONE3000 is disconnected', async () => {
    useCaptureStore.setState({ account: [tone(7, 'My TS9')] })
    useTone3000Auth.setState({ status: 'connected' })
    useTone3000Auth.setState({ status: 'anonymous' })
    expect(useCaptureStore.getState().account).toEqual([])
  })

  it('does not search for what the starter rig has', async () => {
    useSettingsStore.setState({ aiToneSearch: true })
    await review()
    expect(screen.getByText('2 captures needed')).toBeInTheDocument()
    expect(listAccountTones).not.toHaveBeenCalled()
    expect(searchTone3000ForQuery).not.toHaveBeenCalled()
  })

  it('needs a capture again once its file was cleared', async () => {
    const pedal = await review()
    fireEvent.click(pedal.getByRole('button', { name: 'Use: Ibanez TS9 Tube Screamer' }))
    expect(await pedal.findByText('Using Tone 86314')).toBeInTheDocument()
    await clearAssetCache()
    await act(() => useAiRigStore.getState().refreshLibrary())
    expect(pedal.getByText('Needs a capture')).toBeInTheDocument()
    expect(screen.getByText('2 captures needed')).toBeInTheDocument()
  })

  it('searches only on a click when the user said no', async () => {
    useSettingsStore.setState({ aiToneSearch: null })
    const pedal = await review(UNKNOWN_GEAR)
    fireEvent.click(screen.getByRole('button', { name: 'No, I’ll search' }))
    expect(searchTone3000ForQuery).not.toHaveBeenCalled()
    fireEvent.click(pedal.getByRole('button', { name: 'Search' }))
    await waitFor(() => expect(searchTone3000ForQuery).toHaveBeenCalledTimes(1))
  })

  it('downloads the best file of a capture, and offers the others', async () => {
    vi.mocked(searchTone3000ForQuery).mockResolvedValue([tone(7, 'TS9 at noon', 3)])
    vi.mocked(apiListModels).mockResolvedValue(
      page([model(1, '1', 'standard'), model(2, '2', 'nano'), model(3, '2', 'standard')]),
    )
    const pedal = await review()
    fireEvent.click(pedal.getByRole('button', { name: 'Search' }))
    fireEvent.click(await pedal.findByRole('button', { name: 'Use: TS9 at noon' }))
    expect(await pedal.findByText('Using TS9 at noon')).toBeInTheDocument()
    expect(apiDownloadModel).toHaveBeenCalledExactlyOnceWith('/m/3')
    expect(screen.getByText('1 capture needed')).toBeInTheDocument()
    expect(await pedal.findByLabelText('File')).toHaveTextContent('File 3')
    expect(pedal.getByRole('button', { name: 'In use: TS9 at noon' })).toBeDisabled()
  })

  it('downloads a starter rig match with Use', async () => {
    const pedal = await review()
    fireEvent.click(pedal.getByRole('button', { name: 'Use: Ibanez TS9 Tube Screamer' }))
    expect(await pedal.findByText('Using Tone 86314')).toBeInTheDocument()
    expect(apiGetTone).toHaveBeenCalledWith(86314)
  })

  it('gets every capture after one confirmation, and a failure leaves the others alone', async () => {
    vi.mocked(apiDownloadModel).mockImplementation(async (url) => {
      if (url === '/m/863140') throw new Error('Download failed: 500')
      return new Blob(['{}'])
    })
    const pedal = await review()
    fireEvent.click(screen.getByRole('button', { name: 'Get captures' }))
    const confirm = within(screen.getByRole('dialog', { name: 'GET CAPTURES' }))
    expect(confirm.getByText('Ibanez TS9 Tube Screamer')).toBeInTheDocument()
    expect(confirm.getByText(/by madhatteramplab · T3K · Starter rig/)).toBeInTheDocument()
    expect(apiDownloadModel).not.toHaveBeenCalled()

    fireEvent.click(confirm.getByRole('button', { name: 'Download 2' }))
    expect(await screen.findByText('1 capture needed')).toBeInTheDocument()
    expect(pedal.getByRole('alert')).toHaveTextContent('Download failed')

    vi.mocked(apiDownloadModel).mockResolvedValue(new Blob(['{}']))
    fireEvent.click(pedal.getByRole('button', { name: /^Try again/ }))
    expect(await pedal.findByText(/^Using/)).toBeInTheDocument()
  })

  it('waits for a capture that is already downloading instead of calling it failed', async () => {
    let finish = () => {}
    vi.mocked(apiDownloadModel).mockImplementationOnce(
      () => new Promise((resolve) => (finish = () => resolve(new Blob(['{}'])))),
    )
    const pedal = await review()
    fireEvent.click(pedal.getByRole('button', { name: 'Use: Ibanez TS9 Tube Screamer' }))
    await waitFor(() => expect(apiDownloadModel).toHaveBeenCalledTimes(1))
    const { compiled } = useAiRigStore.getState()
    const wanted = compiled!.resolutions
      .filter((r) => r.blockId === 'ts')
      .map((capture) => ({
        capture,
        candidate: { id: 'other', toneId: 1 } as Wanted['candidate'],
      }))
    const failed = vi.spyOn(toast, 'error')
    const getting = useCaptureStore.getState().getCaptures(wanted)
    finish()
    await act(() => getting)
    expect(wanted).toHaveLength(1)
    expect(failed).not.toHaveBeenCalled()
    expect(apiDownloadModel).toHaveBeenCalledTimes(1)
    expect(await pedal.findByText('Using Tone 86314')).toBeInTheDocument()
    failed.mockRestore()
  })

  it('offers to connect in place, and searches by itself once connected', async () => {
    useSettingsStore.setState({ aiToneSearch: true })
    vi.mocked(searchTone3000ForQuery).mockRejectedValue(new Error('Not authenticated'))
    const pedal = await review(UNKNOWN_GEAR)
    expect(await pedal.findByRole('button', { name: 'Connect TONE3000' })).toBeInTheDocument()
    // The second block would fail in the same way.
    expect(searchTone3000ForQuery).toHaveBeenCalledTimes(1)

    vi.mocked(searchTone3000ForQuery).mockResolvedValue([tone(7, 'TS9 at noon')])
    act(() => useTone3000Auth.setState({ status: 'connected' }))
    expect(await pedal.findByRole('button', { name: 'Use: TS9 at noon' })).toBeInTheDocument()
    await waitFor(() => expect(searchTone3000ForQuery).toHaveBeenCalledTimes(3))
  })

  it.each([
    [new TypeError('Failed to fetch'), /can’t be reached/],
    [new Error('API 429 on /search'), /too many requests/],
    [new Error('API 500 on /search'), /answered with an error/],
  ])('says what went wrong with a search: %s', async (error, message) => {
    vi.mocked(searchTone3000ForQuery).mockRejectedValue(error)
    const pedal = await review()
    fireEvent.click(pedal.getByRole('button', { name: 'Search' }))
    expect(await pedal.findByText(message)).toBeInTheDocument()
    vi.mocked(searchTone3000ForQuery).mockResolvedValue([])
    fireEvent.click(pedal.getByRole('button', { name: 'Try again' }))
    expect(await pedal.findByText(/TONE3000 has nothing for/)).toBeInTheDocument()
  })

  it('takes a capture chosen in the TONE3000 browser', async () => {
    const pedal = await review()
    fireEvent.click(pedal.getByRole('button', { name: 'Browse TONE3000' }))
    const pick = useTone3000Browser.getState().pick!
    expect(pick).toMatchObject({ gear: 'pedal', slot: 'model', query: 'Ibanez TS9 Tube Screamer' })
    act(() => {
      pick.onPick({
        id: 'mine',
        kind: 'model',
        name: 'My TS9',
        creator: 'me',
        toneTitle: null,
        tone: null,
      } as Tone3000LibraryEntry)
      useTone3000Browser.getState().closeBrowser()
    })
    expect(await pedal.findByText('Using My TS9')).toBeInTheDocument()
  })

  it('puts another capture on a channel of its own for one scene', async () => {
    vi.mocked(searchTone3000ForQuery).mockResolvedValue([
      { ...tone(9, 'JCM 900 stack'), gear: 'amp-cab' } as Tone,
    ])
    await review()
    const rig = within(screen.getByRole('group', { name: 'Generated rig' }))
    fireEvent.click(rig.getByRole('button', { name: /^Amp/ }))
    const amp = within(screen.getByRole('region', { name: /^Amp.* settings/ }))
    fireEvent.click(amp.getByRole('button', { name: 'Use: Full Rig Peavey 5150 + Mesa 4x12' }))
    const first = (await amp.findByText(/^Using/)).textContent

    fireEvent.click(screen.getByRole('radio', { name: /2 Lead/ }))
    fireEvent.click(amp.getByRole('radio', { name: 'Channel B, empty, starts as a copy of A' }))
    expect(amp.getByText(first!)).toBeInTheDocument()
    fireEvent.change(amp.getByRole('textbox', { name: 'Search TONE3000' }), {
      target: { value: 'JCM 900' },
    })
    fireEvent.click(amp.getByRole('button', { name: 'Search' }))
    fireEvent.click(await amp.findByRole('button', { name: 'Use: JCM 900 stack' }))
    expect(await amp.findByText('Using JCM 900 stack')).toBeInTheDocument()
    expect(amp.getByText('Channel B: Scene 2')).toBeInTheDocument()

    fireEvent.click(screen.getByRole('radio', { name: /1 Rhythm/ }))
    expect(amp.getByText(first!)).toBeInTheDocument()
    const block = useAiRigStore.getState().compiled!.preset.blocks.find((b) => b.id === 'amp')!
    expect(block.channels!.filter(Boolean)).toHaveLength(2)
    expect(block.channels![0]!.modelId).not.toBe(block.channels![1]!.modelId)
  })

  it('searches for the new gear after a refine changes it', async () => {
    const pedal = await review(UNKNOWN_GEAR)
    expect(pedal.getByRole('textbox')).toHaveValue('Darkglass B7K')
    setAiBackendsForTest({ webllm: createMockBackend(['Klon Centaur', 'Zorblax 9']) })
    await act(() => useAiRigStore.getState().generate('use a klon', { refine: true }))
    const after = within(screen.getByRole('region', { name: 'Pedal settings' }))
    expect(after.getByRole('textbox')).toHaveValue('Klon Centaur')
  })

  it('shows the model on one line once it is downloaded', () => {
    const { rerender } = render(<AiRigDialog rig={null} context={null} />)
    expect(screen.getByLabelText('AI model', { selector: 'button, select' })).toBeInTheDocument()
    act(() => useAiRigStore.setState({ cachedByTier: { compact: true, builtin: true } }))
    rerender(<AiRigDialog rig={null} context={null} />)
    expect(screen.queryByText(/Downloads once/)).not.toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Change the AI model' }))
    expect(screen.getByRole('button', { name: 'Delete download' })).toBeInTheDocument()
  })

  it('keeps the refine text when refining fails', async () => {
    const backend = createMockBackend()
    setAiBackendsForTest({ webllm: backend })
    await useAiRigStore.getState().generate('Peavey 5150')
    backend.generate = vi.fn(async () => {
      throw new Error('GPU lost')
    })
    render(<AiRigDialog rig={null} context={null} />)
    const field = screen.getByRole('textbox', { name: 'Change something' })
    fireEvent.change(field, { target: { value: 'make it tighter still' } })
    fireEvent.click(screen.getByRole('button', { name: 'Refine' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('GPU lost')
    expect(field).toHaveValue('make it tighter still')
  })

  it('blocks WebGPU generation while CAPTURE training is active', () => {
    act(() => {
      useCaptureActivity.setState({ training: true })
    })
    useAiRigStore.setState({ prompt: 'Peavey 5150 high gain' })
    render(<AiRigDialog rig={null} context={null} />)

    expect(screen.getByRole('alert')).toHaveTextContent(/CAPTURE training is using WebGPU/i)
    expect(screen.getByRole('button', { name: 'Generate rig' })).toBeDisabled()
  })

  it('saves a new preset each time, keeping edits made to the first', async () => {
    await useAiRigStore.getState().generate('Peavey 5150')
    render(<AiRigDialog rig={null} context={null} />)
    fireEvent.click(screen.getByRole('button', { name: 'Save preset' }))
    await waitFor(async () => expect(await listPresets()).toHaveLength(1))
    const [first] = await listPresets()
    await savePreset({ ...first!, name: 'Edited' })

    act(() => useAiRigStore.setState({ open: true }))
    fireEvent.click(await screen.findByRole('button', { name: 'Save preset' }))
    await waitFor(async () => expect(await listPresets()).toHaveLength(2))
    expect((await listPresets()).map((p) => p.name).sort()).toEqual([
      '5150 Rhythm & Lead',
      'Edited',
    ])
  })

  it('applying without saving leaves the loaded preset out of the next save', async () => {
    useCurrentPresetStore.setState({ saved: { id: 'mine', name: 'Mine' } as Preset })
    await useAiRigStore.getState().generate('Peavey 5150')
    const rig = {} as Parameters<typeof AiRigDialog>[0]['rig']
    render(<AiRigDialog rig={rig} context={{} as AudioContext} />)
    fireEvent.click(screen.getByRole('button', { name: 'Apply to rig' }))
    await waitFor(() => expect(applyPreset).toHaveBeenCalled())
    await waitFor(() => expect(useCurrentPresetStore.getState().saved).toBeNull())
  })
})
