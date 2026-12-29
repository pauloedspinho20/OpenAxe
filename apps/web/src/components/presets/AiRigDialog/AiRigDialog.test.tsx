import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { importTone3000Hit, searchTone3000ForQuery } from '../../../ai/assetResolver'
import { setAiBackendsForTest, useAiRigStore } from '../../../ai/aiStore'
import type { RigAiBackend } from '../../../ai/backend'
import { useCaptureActivity } from '../../../capture/captureActivity'
import { applyPreset } from '../../../presets/apply'
import { listPresets, savePreset } from '../../../presets/presetStore'
import type { Preset } from '../../../presets/types'
import { useCurrentPresetStore } from '../../../state/currentPresetStore'
import type { Tone3000LibraryEntry } from '../../../tone3000/library'
import type { Tone } from '../../../tone3000/types'
import { AiRigDialog } from './AiRigDialog'

vi.mock('../../../presets/unsavedChanges', () => ({ hasUnsavedChanges: () => false }))
vi.mock('../../../ai/assetResolver', async (original) => ({
  ...(await original<typeof import('../../../ai/assetResolver')>()),
  searchTone3000ForQuery: vi.fn(),
  importTone3000Hit: vi.fn(),
}))
vi.mock('../../../presets/apply', () => ({
  applyPreset: vi.fn(async () => ({ missingAssets: [] })),
}))

function createMockBackend(): RigAiBackend {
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
          { id: 'ts', kind: 'pedal' as const, assetQuery: 'Ibanez TS9 Tube Screamer' },
          { id: 'amp', kind: 'amp-cab' as const, assetQuery: 'Peavey 5150' },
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

describe('AiRigDialog', () => {
  beforeEach(() => {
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
    fireEvent.change(refineInput, { target: { value: 'add a noise gate' } })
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

  it('imports a capture from TONE3000 for the selected block', async () => {
    const tone = {
      id: 7,
      title: 'TS9 at noon',
      url: 'https://example.com/7',
      license: 't3k',
      user: { username: 'sam' },
    } as unknown as Tone
    vi.mocked(searchTone3000ForQuery).mockResolvedValue([tone])
    vi.mocked(importTone3000Hit).mockResolvedValue({
      id: 'ts9',
      name: 'TS9 at noon',
    } as Tone3000LibraryEntry)
    await useAiRigStore.getState().generate('Peavey 5150')
    render(<AiRigDialog rig={null} context={null} />)

    const pedal = within(screen.getByRole('region', { name: 'Pedal settings' }))
    fireEvent.click(pedal.getByRole('button', { name: 'Search' }))
    fireEvent.click(await pedal.findByRole('button', { name: 'Import TS9 at noon' }))
    expect(await pedal.findByText('Using TS9 at noon')).toBeInTheDocument()
    expect(searchTone3000ForQuery).toHaveBeenCalledWith('pedal', 'Ibanez TS9 Tube Screamer', 3)
    expect(screen.getByText('1 capture needed')).toBeInTheDocument()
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
    fireEvent.change(field, { target: { value: 'add a gate' } })
    fireEvent.click(screen.getByRole('button', { name: 'Refine' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('GPU lost')
    expect(field).toHaveValue('add a gate')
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
