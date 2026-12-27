import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { setAiBackendsForTest, useAiRigStore } from '../../../ai/aiStore'
import type { RigAiBackend } from '../../../ai/backend'
import { useCaptureActivity } from '../../../capture/captureActivity'
import { AiRigDialog } from './AiRigDialog'

function createMockBackend(): RigAiBackend {
  return {
    kind: 'webllm',
    ensureLoaded: vi.fn(async (_id, onProgress) => {
      onProgress?.({ progress: 1, text: 'Ready' })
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
      cachedByTier: { compact: false, quality: false, builtin: true },
      status: 'idle',
      progress: null,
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

  it('blocks WebGPU generation while CAPTURE training is active', () => {
    act(() => {
      useCaptureActivity.setState({ training: true })
    })
    useAiRigStore.setState({ prompt: 'Peavey 5150 high gain' })
    render(<AiRigDialog rig={null} context={null} />)

    expect(screen.getByRole('alert')).toHaveTextContent(/CAPTURE training is using WebGPU/i)
    expect(screen.getByRole('button', { name: 'GENERATE RIG' })).toBeDisabled()
  })
})
