import { toast } from '@openaxe/ui'
import { create } from 'zustand'
import { Tone3000Library, type Tone3000LibraryEntry } from '../tone3000/library'
import {
  AI_MODEL_OPTIONS,
  BUILTIN_AI_OPTION,
  RETIRED_AI_MODELS,
  detectAiCapabilities,
  type AiCapabilities,
  type AiModelTier,
  type RetiredAiModel,
  type RetryReason,
  type RigAiBackend,
} from './backend'
import type { BlueprintPath, ChannelLetter, RigBlueprint } from './blueprint'
import type { DesignStep } from './designProgress'
import { compileBlueprintToPreset, type CompileBlueprintResult } from './blueprintToPreset'
import { changeRig } from './changeRig'
import { BuiltinAiRigBackend } from './builtinAiBackend'
import { AI_TIER_STORAGE_KEY } from './modelCache'
import { fixChannels, keepOverrides, moveSceneToChannel } from './rigChannels'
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
  /** The `RETIRED_AI_MODELS` an earlier version downloaded that are still on this device. */
  retiredModelsCached: readonly RetiredAiModel[]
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
  /** The captures on this device, as the rig was last matched with them. */
  library: readonly Tone3000LibraryEntry[]

  openDialog: () => void
  closeDialog: () => void
  probeCapabilities: () => Promise<AiCapabilities>
  refreshCacheStatus: () => Promise<void>
  setTier: (tier: AiModelTier) => void
  setPrompt: (prompt: string) => void
  generate: (promptText: string, options?: { refine?: boolean }) => Promise<void>
  cancel: () => void
  setAssetOverride: (key: string, asset: { id: string; name: string }) => Promise<void>
  /** Puts a block on another channel in one scene. An empty one starts as a copy. */
  setSceneChannel: (blockId: string, channel: ChannelLetter, scene: number) => void
  /** Matches the rig again with the captures there are now. */
  refreshLibrary: () => Promise<void>
  /** Change what the AI designed. A later refine starts from the changed rig. */
  setBlockPreset: (blockId: string, slug: string, scene: number) => void
  setPathMix: (path: number, mix: Pick<BlueprintPath, 'levelDb' | 'pan'>) => void
  clearResult: () => void
  unloadModel: () => Promise<void>
  deleteCachedModel: (tier?: AiModelTier) => Promise<void>
  deleteRetiredModels: () => Promise<void>
}

/** The rig after a change by hand, under the id it already has. */
function recompile({
  blueprint,
  compiled,
  assetOverrides,
  library,
}: Pick<AiRigState, 'blueprint' | 'compiled' | 'assetOverrides' | 'library'>): Partial<AiRigState> {
  if (!blueprint) return {}
  return {
    compiled: compileBlueprintToPreset(blueprint, library, {
      ...(compiled && { id: compiled.preset.id, now: compiled.preset.createdAt }),
      assetOverrides: new Map(Object.entries(assetOverrides)),
    }),
  }
}

let libraryReads = 0

/** Reads the captures there are now. When two reads overlap, the later one counts. */
async function readLibrary(): Promise<void> {
  const read = ++libraryReads
  const library = await Tone3000Library.listCached()
  if (read === libraryReads) useAiRigStore.setState({ library })
}

export const useAiRigStore = create<AiRigState>((set, get) => ({
  open: false,
  capabilities: null,
  tier: readSavedTier(),
  cachedByTier: {},
  retiredModelsCached: [],
  status: 'idle',
  activity: null,
  downloadedModel: false,
  error: null,
  prompt: '',
  blueprint: null,
  compiled: null,
  warnings: [],
  assetOverrides: {},
  library: [],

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
    const [compact, ...retired] = await Promise.all(
      [modelIdForTier('compact'), ...RETIRED_AI_MODELS.map((m) => m.modelId)].map((id) =>
        webllm.isCached(id).catch(() => false),
      ),
    )
    set({
      cachedByTier: { compact: compact!, builtin: true },
      retiredModelsCached: RETIRED_AI_MODELS.filter((_, i) => retired[i]),
    })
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
      // The rig there is now stays until this one is done, and so do the captures chosen for it.
      ...(!isRefine && { prompt: trimmed }),
    })

    try {
      // A plain change needs no model, not even a loaded one.
      const changed = isRefine && prevBlueprint ? changeRig(prevBlueprint, trimmed) : null
      const askModel = async () => {
        const library = await Tone3000Library.listCached()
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

        controller.signal.throwIfAborted()
        set({
          status: 'generating',
          activity: { phase: 'designing', refining: isRefine },
        })

        return backend.generate(modelId, {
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
      }
      const res = changed ? { blueprint: changed, warnings: [] } : await askModel()

      if (controller.signal.aborted) return
      // Read again: captures can be downloaded, or deleted, while the model works.
      await readLibrary()
      if (controller.signal.aborted) return
      // A capture chosen by hand gives way when the change asks for other gear.
      const assetOverrides =
        isRefine && prevBlueprint
          ? keepOverrides(get().assetOverrides, prevBlueprint, res.blueprint)
          : {}
      const compiled = compileBlueprintToPreset(res.blueprint, get().library, {
        assetOverrides: new Map(Object.entries(assetOverrides)),
      })

      set({
        status: 'ready',
        activity: null,
        blueprint: res.blueprint,
        assetOverrides,
        compiled,
        warnings: [...res.warnings, ...compiled.warnings],
        ...(!changed && { cachedByTier: { ...get().cachedByTier, [tier]: true } }),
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
    const { blueprint, compiled, assetOverrides } = get()
    if (!blueprint) {
      set({ assetOverrides: { ...assetOverrides, [key]: asset } })
      return
    }
    const resolutions = compiled?.resolutions ?? []
    const shared = resolutions.find((r) => r.copyOf && `${r.blockId}:${r.channel}` === key)
    const edit = shared
      ? fixChannels({ blueprint, assetOverrides }, resolutions, shared.blockId)
      : { blueprint, assetOverrides }
    // Before the wait, so that a second choice made during it builds on this one.
    set({ ...edit, assetOverrides: { ...edit.assetOverrides, [key]: asset } })
    await readLibrary()
    set(recompile(get()))
  },

  setSceneChannel(blockId, channel, scene) {
    const { blueprint, compiled, assetOverrides } = get()
    if (!blueprint || !compiled) return
    const edit = moveSceneToChannel(
      { blueprint, assetOverrides },
      compiled.resolutions,
      blockId,
      scene,
      channel,
    )
    set({ ...edit, ...recompile({ ...get(), ...edit }) })
  },

  async refreshLibrary() {
    const before = Object.entries(get().assetOverrides)
    await readLibrary()
    const { library, assetOverrides } = get()
    const cached = new Set(library.map((entry) => entry.id))
    // Only choices made before the read: a later one is of a file the read may have missed.
    const gone = before.filter(([key, { id }]) => !cached.has(id) && assetOverrides[key]?.id === id)
    if (gone.length > 0) {
      const lost = new Set(gone.map(([key]) => key))
      set({
        assetOverrides: Object.fromEntries(
          Object.entries(assetOverrides).filter(([key]) => !lost.has(key)),
        ),
      })
    }
    set(recompile(get()))
  },

  setBlockPreset(blockId, slug, scene) {
    const blueprint = get().blueprint
    if (!blueprint) return
    const inScene = blueprint.scenes[scene]?.presets?.[blockId] !== undefined
    const next: RigBlueprint = {
      ...blueprint,
      // Settings the AI put on top of the old preset would change the sound of the new one.
      blocks: blueprint.blocks.map((block) => {
        if (block.id !== blockId || inScene) return block
        const { params: _, ...rest } = block
        return { ...rest, preset: slug }
      }),
      scenes: blueprint.scenes.map((s, i) => {
        if (i !== scene) return s
        const { [blockId]: _, ...params } = s.params ?? {}
        return {
          ...s,
          ...(s.params && { params }),
          ...(inScene && { presets: { ...s.presets, [blockId]: slug } }),
        }
      }),
    }
    set({ blueprint: next, ...recompile({ ...get(), blueprint: next }) })
  },

  setPathMix(path, mix) {
    const blueprint = get().blueprint
    if (!blueprint?.paths) return
    const next: RigBlueprint = {
      ...blueprint,
      paths: blueprint.paths.map((p, i) => (i === path ? { ...p, ...mix } : p)),
    }
    set({ blueprint: next, ...recompile({ ...get(), blueprint: next }) })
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

  async deleteRetiredModels() {
    const webllm = getBackendForTier('compact')
    for (const { modelId } of get().retiredModelsCached) await webllm.clearCache(modelId)
    await get().refreshCacheStatus()
  },
}))

const STASH_KEY = 'openaxe:ai-rig-stash'

/**
 * Connecting TONE3000 can leave the page (the desktop app, or a blocked popup), which would lose
 * the rig. Keeps it for this window until `restoreStashedRig`.
 */
export function stashRig(): void {
  const { prompt, blueprint, assetOverrides } = useAiRigStore.getState()
  if (!blueprint) return
  try {
    sessionStorage.setItem(STASH_KEY, JSON.stringify({ prompt, blueprint, assetOverrides }))
  } catch {
    // Without storage, connecting still works.
  }
}

export function dropStashedRig(): void {
  try {
    sessionStorage.removeItem(STASH_KEY)
  } catch {
    // Nothing was stored.
  }
}

/** Reopens the builder on the rig it had before connecting left the page. */
export async function restoreStashedRig(): Promise<void> {
  try {
    const raw = sessionStorage.getItem(STASH_KEY)
    if (!raw) return
    dropStashedRig()
    const stash = JSON.parse(raw) as Pick<AiRigState, 'prompt' | 'blueprint' | 'assetOverrides'>
    await readLibrary()
    const { library } = useAiRigStore.getState()
    useAiRigStore.setState({
      ...stash,
      ...recompile({ ...stash, compiled: null, library }),
      status: 'ready',
    })
    useAiRigStore.getState().openDialog()
  } catch {
    // A rig that can't be read back is generated again.
  }
}
