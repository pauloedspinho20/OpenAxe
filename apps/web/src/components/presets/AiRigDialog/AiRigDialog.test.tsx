import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { setAiBackendsForTest, useAiRigStore } from '../../../ai/aiStore'
import type { RigAiBackend } from '../../../ai/backend'
import { useCaptureActivity } from '../../../capture/captureActivity'
import { applyPreset } from '../../../presets/apply'
import { listPresets, savePreset } from '../../../presets/presetStore'
import type { Preset } from '../../../presets/types'
import { useCurrentPresetStore } from '../../../state/currentPresetStore'
import { AiRigDialog } from './AiRigDialog'

vi.mock('../../../presets/unsavedChanges', () => ({ hasUnsavedChanges: () => false }))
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
        name: /Peavey 5150 with a tubescreamer for scene 1/i,
      }),
    )
    fireEvent.click(screen.getByRole('button', { name: 'GENERATE RIG' }))

    await waitFor(() => {
      expect(screen.getByText('5150 Rhythm & Lead')).toBeInTheDocument()
    })

    // Scene 1: delay is OFF
    expect(screen.getByText(/delay · OFF/i)).toBeInTheDocument()
    expect(screen.getByText(/reverb · OFF/i)).toBeInTheDocument()

    // Switch to Scene 2: delay and reverb turn ON
    fireEvent.click(screen.getByRole('tab', { name: /Scene 2: Lead/i }))
    expect(screen.getByText(/delay · ON/i)).toBeInTheDocument()
    expect(screen.getByText(/reverb · ON/i)).toBeInTheDocument()

    // Refine the rig
    const refineInput = screen.getByPlaceholderText(/Refine this rig/i)
    fireEvent.change(refineInput, { target: { value: 'add a noise gate' } })
    fireEvent.click(screen.getByRole('button', { name: 'REFINE' }))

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
    fireEvent.click(screen.getByRole('button', { name: 'GENERATE RIG' }))

    const status = await screen.findByText('Reading your request')
    expect(status).toHaveAttribute('role', 'status')
    // Nothing measures the design, so no bar pretends to.
    expect(screen.queryByRole('progressbar')).not.toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
    await waitFor(() => expect(status).not.toBeInTheDocument())
    expect(screen.getByRole('textbox', { name: /Describe the guitar/i })).toHaveValue(
      'Three-way bass',
    )
  })

  it('draws parallel paths, and which of them a scene mutes', async () => {
    const backend = createMockBackend()
    backend.generate = vi.fn(async () => ({
      blueprint: {
        name: 'Two paths',
        paths: [{ name: 'Clean' }, { name: 'Dirt' }],
        blocks: [
          { id: 'eq', kind: 'eq' as const, path: 1 },
          { id: 'dly', kind: 'delay' as const, path: 2 },
        ],
        scenes: [
          { name: 'Both', on: ['eq', 'dly'] },
          { name: 'Clean', on: ['eq'], paths: [1] },
        ],
      },
      warnings: [],
    }))
    setAiBackendsForTest({ webllm: backend })
    await useAiRigStore.getState().generate('two paths')
    render(<AiRigDialog rig={null} context={null} />)

    const paths = within(screen.getByRole('list', { name: 'Parallel paths' }))
    expect(paths.getByText('1. Clean')).toBeInTheDocument()
    expect(paths.getByText('2. Dirt')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('tab', { name: /Scene 2/ }))
    expect(paths.getByText('1. Clean')).toBeInTheDocument()
    expect(paths.getByText('2. Dirt · MUTED')).toBeInTheDocument()
  })

  it('keeps the refine text when refining fails', async () => {
    const backend = createMockBackend()
    setAiBackendsForTest({ webllm: backend })
    await useAiRigStore.getState().generate('Peavey 5150')
    backend.generate = vi.fn(async () => {
      throw new Error('GPU lost')
    })
    render(<AiRigDialog rig={null} context={null} />)
    const field = screen.getByPlaceholderText(/Refine this rig/i)
    fireEvent.change(field, { target: { value: 'add a gate' } })
    fireEvent.click(screen.getByRole('button', { name: 'REFINE' }))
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
    expect(screen.getByRole('button', { name: 'GENERATE RIG' })).toBeDisabled()
  })

  it('saves a new preset each time, keeping edits made to the first', async () => {
    await useAiRigStore.getState().generate('Peavey 5150')
    render(<AiRigDialog rig={null} context={null} />)
    fireEvent.click(screen.getByRole('button', { name: 'SAVE AS NEW PRESET' }))
    await waitFor(async () => expect(await listPresets()).toHaveLength(1))
    const [first] = await listPresets()
    await savePreset({ ...first!, name: 'Edited' })

    act(() => useAiRigStore.setState({ open: true }))
    fireEvent.click(await screen.findByRole('button', { name: 'SAVE AS NEW PRESET' }))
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
    fireEvent.click(screen.getByRole('button', { name: 'APPLY TO RIG' }))
    await waitFor(() => expect(applyPreset).toHaveBeenCalled())
    await waitFor(() => expect(useCurrentPresetStore.getState().saved).toBeNull())
  })
})
