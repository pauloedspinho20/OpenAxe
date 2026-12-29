import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { RigAiBackend } from './backend'
import { setAiBackendsForTest, useAiRigStore } from './aiStore'

function createMockBackend(): RigAiBackend & {
  generateSpy: ReturnType<typeof vi.fn>
  clearCacheSpy: ReturnType<typeof vi.fn>
  unloadSpy: ReturnType<typeof vi.fn>
} {
  const generateSpy = vi.fn(async (_modelId, params) => {
    const isRefine = Boolean(params.previousBlueprint)
    return {
      blueprint: {
        name: isRefine ? '5150 Refined' : '5150 Rhythm & Lead',
        tags: ['metal'],
        blocks: [
          { id: 'ts', kind: 'pedal' as const, assetQuery: 'Ibanez TS9 Tube Screamer' },
          { id: 'amp', kind: 'amp-cab' as const, assetQuery: 'Peavey 5150' },
          { id: 'dly', kind: 'delay' as const, params: { model: 'digital', time: 400 } },
          { id: 'rev', kind: 'reverb' as const, params: { reverbAlgorithm: 'hall', wetLevel: 35 } },
        ],
        scenes: [
          { name: 'Rhythm', on: ['ts', 'amp'] },
          { name: 'Lead', on: ['ts', 'amp', 'dly', 'rev'], levelDb: isRefine ? 4 : 2 },
        ],
      },
      warnings: [],
    }
  })
  const clearCacheSpy = vi.fn(async () => undefined)
  const unloadSpy = vi.fn(async () => undefined)

  return {
    kind: 'webllm',
    ensureLoaded: vi.fn(async (_modelId, onProgress) => {
      onProgress?.({ progress: 0.5, text: 'Downloading…' })
      onProgress?.({ progress: 1, text: 'Ready' })
    }),
    generate: generateSpy,
    unload: unloadSpy,
    isCached: vi.fn(async () => false),
    clearCache: clearCacheSpy,
    generateSpy,
    clearCacheSpy,
    unloadSpy,
  }
}

describe('useAiRigStore', () => {
  let mock: ReturnType<typeof createMockBackend>

  beforeEach(() => {
    mock = createMockBackend()
    setAiBackendsForTest({ webllm: mock })
    useAiRigStore.setState({
      open: false,
      tier: 'compact',
      status: 'idle',
      progress: null,
      error: null,
      prompt: '',
      blueprint: null,
      compiled: null,
      warnings: [],
      assetOverrides: {},
      cachedByTier: {},
    })
  })

  afterEach(() => {
    setAiBackendsForTest({ webllm: null, builtin: null })
  })

  it('generates a compiled preset from text, supports iterative refine, and applies manual asset overrides', async () => {
    await useAiRigStore
      .getState()
      .generate('Peavey 5150 with a tubescreamer for scene 1, and a delay and reverb for scene 2')

    let state = useAiRigStore.getState()
    expect(state.status).toBe('ready')
    expect(state.compiled?.preset.name).toBe('5150 Rhythm & Lead')
    expect(state.compiled?.preset.blocks.map((b) => b.id)).toEqual(['ts', 'amp', 'dly', 'rev'])

    await useAiRigStore.getState().setAssetOverride('amp:A', {
      id: 'custom-5150-id',
      name: 'My Custom 5150',
    })
    state = useAiRigStore.getState()
    const ampBlock = state.compiled?.preset.blocks.find((b) => b.id === 'amp')
    expect(ampBlock?.modelId).toBe('custom-5150-id')

    await useAiRigStore.getState().generate('make scene 2 louder', { refine: true })
    state = useAiRigStore.getState()
    expect(state.compiled?.preset.name).toBe('5150 Refined')
    expect(mock.generateSpy).toHaveBeenCalledTimes(2)
  })

  it('clears cached model via backend', async () => {
    await useAiRigStore.getState().deleteCachedModel('compact')
    expect(mock.clearCacheSpy).toHaveBeenCalledWith('Qwen2.5-1.5B-Instruct-q4f16_1-MLC')
  })

  it('finds and deletes the retired 3B model an earlier version downloaded', async () => {
    const retired = 'Qwen2.5-3B-Instruct-q4f16_1-MLC'
    const cached = new Set([retired])
    mock.isCached = vi.fn(async (id: string) => cached.has(id))
    mock.clearCacheSpy.mockImplementation(async (id: string) => void cached.delete(id))

    await useAiRigStore.getState().refreshCacheStatus()
    expect(useAiRigStore.getState().retiredModelCached).toBe(true)

    await useAiRigStore.getState().deleteRetiredModel()
    expect(mock.clearCacheSpy).toHaveBeenCalledWith(retired)
    expect(useAiRigStore.getState().retiredModelCached).toBe(false)
  })

  it('falls back to the compact model when the retired one was the saved choice', async () => {
    localStorage.setItem('openaxe:ai:modelTier', 'quality')
    vi.resetModules()
    const fresh = await import('./aiStore')
    expect(fresh.useAiRigStore.getState().tier).toBe('compact')
    localStorage.removeItem('openaxe:ai:modelTier')
  })
})
