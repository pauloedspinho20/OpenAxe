import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { toast } from '@openaxe/ui'
import { getToasts } from '../../../../packages/ui/src/shared/Toaster/toast'
import { getFactoryBlockPresets } from '../blockPresets/factoryBlockPresets'
import type { RigAiBackend } from './backend'
import { restoreStashedRig, setAiBackendsForTest, stashRig, useAiRigStore } from './aiStore'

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
      onProgress?.({ phase: 'download', progress: 0.5, detail: '512 MB' })
      onProgress?.({ phase: 'gpu', progress: 1 })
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
      activity: null,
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

  it('brings the rig back once after connecting TONE3000 left the page', async () => {
    await useAiRigStore.getState().generate('Peavey 5150')
    await useAiRigStore.getState().setAssetOverride('amp:A', { id: 'mine', name: 'My 5150' })
    stashRig()
    const blank = { open: false, prompt: '', blueprint: null, compiled: null, assetOverrides: {} }
    useAiRigStore.setState(blank)
    await restoreStashedRig()

    const { open, prompt, compiled } = useAiRigStore.getState()
    expect({ open, prompt }).toEqual({ open: true, prompt: 'Peavey 5150' })
    expect(compiled?.preset.blocks.find((b) => b.id === 'amp')?.modelId).toBe('mine')

    useAiRigStore.setState(blank)
    await restoreStashedRig()
    expect(useAiRigStore.getState().compiled).toBeNull()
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

    await useAiRigStore.getState().generate('make it heavier', { refine: true })
    state = useAiRigStore.getState()
    expect(state.compiled?.preset.name).toBe('5150 Refined')
    expect(mock.generateSpy).toHaveBeenCalledTimes(2)
  })

  it.each(['fails', 'is cancelled'])(
    'keeps the captures chosen for the rig when a new one %s',
    async (end) => {
      const store = useAiRigStore.getState()
      await store.generate('Peavey 5150')
      await store.setAssetOverride('amp:A', { id: 'mine', name: 'My 5150' })
      mock.generateSpy.mockImplementationOnce(async () => {
        if (end === 'is cancelled') store.cancel()
        throw new Error('GPU lost')
      })
      await store.generate('Something else')
      expect(useAiRigStore.getState().status).toBe(end === 'fails' ? 'error' : 'ready')
      store.setBlockPreset('dly', 'slapback', 0)
      const ampId = () =>
        useAiRigStore.getState().compiled?.preset.blocks.find((b) => b.id === 'amp')?.modelId
      expect(ampId()).toBe('mine')

      await store.generate('Peavey 5150 again')
      expect(useAiRigStore.getState().assetOverrides).toEqual({})
      expect(ampId()).not.toBe('mine')
    },
  )

  it('makes a plain change without the model', async () => {
    const store = useAiRigStore.getState()
    await store.generate('Peavey 5150')
    await store.generate('remove the delay', { refine: true })
    const { status, compiled } = useAiRigStore.getState()
    expect(status).toBe('ready')
    expect(compiled?.preset.blocks.map((b) => b.id)).toEqual(['ts', 'amp', 'rev'])
    expect(mock.ensureLoaded).toHaveBeenCalledTimes(1)
    expect(mock.generateSpy).toHaveBeenCalledTimes(1)
  })

  it('keeps changes made by hand in the rig, and refines from them', async () => {
    mock.generateSpy.mockResolvedValueOnce({
      blueprint: {
        name: 'Two paths',
        paths: [{ name: 'Clean' }, { name: 'Dirt' }],
        blocks: [
          { id: 'comp', kind: 'compressor', path: 1, params: { ratio: 20 } },
          { id: 'dly', kind: 'delay', path: 2 },
        ],
        scenes: [
          { name: 'Both', on: ['comp', 'dly'] },
          { name: 'Bass', on: ['comp'], presets: { comp: 'bass-leveler' } },
        ],
      },
      warnings: [],
    })
    const store = useAiRigStore.getState()
    await store.generate('two paths')
    const id = useAiRigStore.getState().compiled!.preset.id

    store.setBlockPreset('comp', 'country-squash', 0)
    store.setPathMix(1, { levelDb: -6 })
    store.setPathMix(1, { pan: 0.5 })

    const { blueprint, compiled } = useAiRigStore.getState()
    const expectPreset = (scene: number, slug: string) => {
      const preset = getFactoryBlockPresets('compressor').find((p) => p.id.endsWith(slug))!
      expect(compiled!.preset.scenes![scene]!.blocks.comp!.params).toMatchObject(preset.params)
    }
    // The AI's own ratio went with the preset it was meant for; scene 2 has a preset of its own.
    expectPreset(0, 'country-squash')
    expectPreset(1, 'bass-leveler')
    const mixer = compiled!.preset.blocks.find((b) => b.kind === 'mixer')!
    expect(mixer.params.in1_level).toBeCloseTo(10 ** (-6 / 20) / 2)
    expect(mixer.params.in1_pan).toBe(0.5)
    expect(compiled!.preset.id).toBe(id)

    await store.generate('louder', { refine: true })
    expect(mock.generateSpy).toHaveBeenLastCalledWith(
      expect.anything(),
      expect.objectContaining({ previousBlueprint: blueprint }),
    )
  })

  it('says what it is doing, from the events of the model', async () => {
    const seen: unknown[] = []
    const stop = useAiRigStore.subscribe((s, prev) => {
      if (s.activity !== prev.activity) seen.push(s.activity)
    })
    mock.generateSpy.mockImplementationOnce(async (_id, params) => {
      params.onDesignStep({ type: 'block', kind: 'eq', path: 2 })
      params.onRetry('misfit')
      return { blueprint: { name: 'X', blocks: [], scenes: [{ name: 'A', on: [] }] }, warnings: [] }
    })
    await useAiRigStore.getState().generate('Peavey 5150')
    stop()
    expect(seen).toEqual([
      { phase: 'preparing' },
      { phase: 'download', progress: 0.5, detail: '512 MB' },
      { phase: 'gpu', progress: 1 },
      { phase: 'designing', refining: false },
      { phase: 'designing', refining: false, step: { type: 'block', kind: 'eq', path: 2 } },
      { phase: 'retrying', refining: false, reason: 'misfit' },
      null,
    ])
    expect(useAiRigStore.getState().downloadedModel).toBe(true)
  })

  it('announces a rig that finishes while the dialog is closed, and only then', async () => {
    getToasts().forEach((t) => toast.dismiss(t.id))
    useAiRigStore.setState({ open: true })
    await useAiRigStore.getState().generate('Peavey 5150')
    expect(getToasts()).toHaveLength(0)

    useAiRigStore.setState({ open: false })
    await useAiRigStore.getState().generate('Peavey 5150')
    expect(getToasts()).toHaveLength(1)
    getToasts()[0]!.action!.onClick()
    expect(useAiRigStore.getState().open).toBe(true)
  })

  it('clears cached model via backend', async () => {
    await useAiRigStore.getState().deleteCachedModel('compact')
    expect(mock.clearCacheSpy).toHaveBeenCalledWith('Qwen3-1.7B-q4f16_1-MLC')
  })

  it('finds and deletes the retired models earlier versions downloaded', async () => {
    const current = 'Qwen3-1.7B-q4f16_1-MLC'
    const retired = ['Qwen2.5-1.5B-Instruct-q4f16_1-MLC', 'Qwen2.5-3B-Instruct-q4f16_1-MLC']
    const cached = new Set([current, ...retired])
    const found = () => useAiRigStore.getState().retiredModelsCached.map((m) => m.modelId)
    mock.isCached = vi.fn(async (id: string) => cached.has(id))
    mock.clearCacheSpy.mockImplementation(async (id: string) => void cached.delete(id))

    await useAiRigStore.getState().refreshCacheStatus()
    expect(found()).toEqual(retired)

    await useAiRigStore.getState().deleteRetiredModels()
    expect(found()).toEqual([])
    expect([...cached]).toEqual([current])
  })

  it('falls back to the compact model when the retired one was the saved choice', async () => {
    localStorage.setItem('openaxe:ai:modelTier', 'quality')
    vi.resetModules()
    const fresh = await import('./aiStore')
    expect(fresh.useAiRigStore.getState().tier).toBe('compact')
    localStorage.removeItem('openaxe:ai:modelTier')
  })
})
