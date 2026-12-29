import { toast } from '@openaxe/ui'
import { create } from 'zustand'
import { Tone3000Library } from '../tone3000/library'
import {
  AI_MODEL_OPTIONS,
  BUILTIN_AI_OPTION,
  RETIRED_AI_MODEL,
  detectAiCapabilities,
  type AiCapabilities,
  type AiModelTier,
  type RetryReason,
  type RigAiBackend,
} from './backend'
import type { RigBlueprint } from './blueprint'
import type { DesignStep } from './designProgress'
import { compileBlueprintToPreset, type CompileBlueprintResult } from './blueprintToPreset'
import { BuiltinAiRigBackend } from './builtinAiBackend'
import { AI_TIER_STORAGE_KEY } from './modelCache'
import { WebLlmRigBackend } from './webllmBackend'

/** What a running generation is doing. Set only by events from the model, never by a timer. */
export type AiActivity =
  | { phase: 'preparing' }
  | { phase: 'download' | 'gpu'; progress: number; detail?: string }
  | { phase: 'designing'; refining: boolean; step?: DesignStep }
  | { phase: 'retrying'; refining: boolean; reason: RetryReason }

export type AiStatus = 'idle' | 'loading-model' | 'generating' | 'ready' | 'error'

function readSavedTier(): AiModelTier {
  try {
    const raw = localStorage.getItem(AI_TIER_STORAGE_KEY)
    if (raw === 'compact' || raw === 'builtin') return raw
  } catch {
    // ignore storage errors
  }
  return 'compact'
}

function saveTier(tier: AiModelTier): void {
  try {
    localStorage.setItem(AI_TIER_STORAGE_KEY, tier)
  } catch {
    // ignore storage errors
  }
}

export function modelIdForTier(tier: AiModelTier): string {
  if (tier === 'builtin') return BUILTIN_AI_OPTION.modelId
  return AI_MODEL_OPTIONS.find((m) => m.tier === tier)?.modelId ?? AI_MODEL_OPTIONS[0]!.modelId
}

let webllmBackendInstance: RigAiBackend | null = null
let builtinBackendInstance: RigAiBackend | null = null
let activeAbort: AbortController | null = null

function getBackendForTier(tier: AiModelTier): RigAiBackend {
  const testBackend = (globalThis as { __openAxeAiTestBackend?: RigAiBackend })
    .__openAxeAiTestBackend
  if (testBackend) return testBackend
  if (tier === 'builtin') {
    builtinBackendInstance ??= new BuiltinAiRigBackend()
    return builtinBackendInstance
  }
  webllmBackendInstance ??= new WebLlmRigBackend()
  return webllmBackendInstance
}

/** Test hook to inject a mock backend without touching WebGPU. */
export function setAiBackendsForTest(backends: {
  webllm?: RigAiBackend | null
  builtin?: RigAiBackend | null
}): void {
  if ('webllm' in backends) webllmBackendInstance = backends.webllm ?? null
  if ('builtin' in backends) builtinBackendInstance = backends.builtin ?? null
}

export interface AiRigState {
  open: boolean
  capabilities: AiCapabilities | null
  tier: AiModelTier
  cachedByTier: Partial<Record<AiModelTier, boolean>>
  /** An earlier version's download of `RETIRED_AI_MODEL` is still on this device. */
  retiredModelCached: boolean
  status: AiStatus
  activity: AiActivity | null
  /** This run downloaded the model, so the download stays on its list of steps. */
  downloadedModel: boolean
  error: string | null
  prompt: string
  blueprint: RigBlueprint | null
  compiled: CompileBlueprintResult | null
  warnings: string[]
  assetOverrides: Record<string, { id: string; name: string }>

  openDialog: () => void
  closeDialog: () => void
  probeCapabilities: () => Promise<AiCapabilities>
  refreshCacheStatus: () => Promise<void>
  setTier: (tier: AiModelTier) => void
  setPrompt: (prompt: string) => void
  generate: (promptText: string, options?: { refine?: boolean }) => Promise<void>
  cancel: () => void
  setAssetOverride: (key: string, asset: { id: string; name: string }) => Promise<void>
  clearResult: () => void
  unloadModel: () => Promise<void>
  deleteCachedModel: (tier?: AiModelTier) => Promise<void>
  deleteRetiredModel: () => Promise<void>
}

export const useAiRigStore = create<AiRigState>((set, get) => ({
  open: false,
  capabilities: null,
  tier: readSavedTier(),
  cachedByTier: {},
  retiredModelCached: false,
  status: 'idle',
  activity: null,
  downloadedModel: false,
  error: null,
  prompt: '',
  blueprint: null,
  compiled: null,
  warnings: [],
  assetOverrides: {},

  openDialog() {
    set({ open: true, error: null })
    void get().probeCapabilities()
    void get().refreshCacheStatus()
  },

  closeDialog() {
    set({ open: false })
  },

  async probeCapabilities() {
    const caps = await detectAiCapabilities()
    const currentTier = get().tier
    let nextTier = currentTier
    if (currentTier === 'builtin' && !caps.builtinAi && caps.webgpu) {
      nextTier = 'compact'
    } else if (currentTier !== 'builtin' && !caps.webgpu && caps.builtinAi) {
      nextTier = 'builtin'
    }
    set({ capabilities: caps, tier: nextTier })
    return caps
  },

  async refreshCacheStatus() {
    const webllm = getBackendForTier('compact')
    const [compact, retiredModelCached] = await Promise.all([
      webllm.isCached(modelIdForTier('compact')).catch(() => false),
      webllm.isCached(RETIRED_AI_MODEL.modelId).catch(() => false),
    ])
    set({ cachedByTier: { compact, builtin: true }, retiredModelCached })
  },

  setTier(tier) {
    saveTier(tier)
    set({ tier, error: null })
  },

  setPrompt(prompt) {
    set({ prompt })
  },

  async generate(promptText, options) {
    const trimmed = promptText.trim()
    if (!trimmed) return

    activeAbort?.abort()
    const controller = new AbortController()
    activeAbort = controller

    const { tier, blueprint: prevBlueprint } = get()
    const backend = getBackendForTier(tier)
    const modelId = modelIdForTier(tier)
    const isRefine = Boolean(options?.refine && prevBlueprint)

    set({
      status: 'loading-model',
      error: null,
      activity: { phase: 'preparing' },
      downloadedModel: false,
      ...(!isRefine && { prompt: trimmed, assetOverrides: {} }),
    })

    try {
      const library = await Tone3000Library.list()
      await backend.ensureLoaded(
        modelId,
        (p) => {
          if (!controller.signal.aborted) {
            set({
              status: 'loading-model',
              activity: p,
              ...(p.phase === 'download' && { downloadedModel: true }),
            })
          }
        },
        controller.signal,
      )

      if (controller.signal.aborted) return
      set({
        status: 'generating',
        activity: { phase: 'designing', refining: isRefine },
      })

      const res = await backend.generate(modelId, {
        prompt: trimmed,
        library,
        previousBlueprint: isRefine ? prevBlueprint : null,
        signal: controller.signal,
        onDesignStep: (step) => {
          if (!controller.signal.aborted) {
            set({ activity: { phase: 'designing', refining: isRefine, step } })
          }
        },
        onRetry: (reason) => {
          if (!controller.signal.aborted) {
            set({ activity: { phase: 'retrying', refining: isRefine, reason } })
          }
        },
      })

      if (controller.signal.aborted) return
      const overrideMap = new Map(Object.entries(isRefine ? get().assetOverrides : {}))
      const compiled = compileBlueprintToPreset(res.blueprint, library, {
        assetOverrides: overrideMap,
      })

      set({
        status: 'ready',
        activity: null,
        blueprint: res.blueprint,
        compiled,
        warnings: [...res.warnings, ...compiled.warnings],
        cachedByTier: { ...get().cachedByTier, [tier]: true },
      })
      if (!get().open) {
        toast.success(`"${compiled.preset.name}" is ready`, {
          description: 'The AI rig builder finished your rig.',
          action: { label: 'View', onClick: () => get().openDialog() },
        })
      }
    } catch (err) {
      // cancel(), or the generation that replaced this one, has already set the state.
      if (controller.signal.aborted) return
      if (err instanceof DOMException && err.name === 'AbortError') {
        set({ status: get().blueprint ? 'ready' : 'idle', activity: null })
        return
      }
      const message = err instanceof Error ? err.message : String(err)
      set({
        status: 'error',
        activity: null,
        error: message,
      })
      if (!get().open) toast.error('The AI rig builder could not finish', { description: message })
    } finally {
      if (activeAbort === controller) activeAbort = null
    }
  },

  cancel() {
    activeAbort?.abort()
    activeAbort = null
    set({ status: get().blueprint ? 'ready' : 'idle', activity: null })
  },

  async setAssetOverride(key, asset) {
    const nextOverrides = { ...get().assetOverrides, [key]: asset }
    const blueprint = get().blueprint
    if (!blueprint) {
      set({ assetOverrides: nextOverrides })
      return
    }
    const library = await Tone3000Library.list()
    const existingId = get().compiled?.preset.id
    const compiled = compileBlueprintToPreset(blueprint, library, {
      ...(existingId && { id: existingId }),
      assetOverrides: new Map(Object.entries(nextOverrides)),
    })
    set({ assetOverrides: nextOverrides, compiled })
  },

  clearResult() {
    set({
      blueprint: null,
      compiled: null,
      warnings: [],
      error: null,
      status: 'idle',
      assetOverrides: {},
    })
  },

  async unloadModel() {
    await Promise.all([
      webllmBackendInstance?.unload().catch(() => undefined),
      builtinBackendInstance?.unload().catch(() => undefined),
    ])
  },

  async deleteCachedModel(targetTier) {
    const tier = targetTier ?? get().tier
    if (tier === 'builtin') return
    const backend = getBackendForTier(tier)
    await backend.clearCache(modelIdForTier(tier))
    await get().refreshCacheStatus()
  },

  async deleteRetiredModel() {
    await getBackendForTier('compact').clearCache(RETIRED_AI_MODEL.modelId)
    await get().refreshCacheStatus()
  },
}))
