import type { Tone3000LibraryEntry } from '../tone3000/library'
import type { RigBlueprint } from './blueprint'
import type { DesignStep } from './designProgress'

export type AiModelTier = 'compact' | 'builtin'

export interface AiModelOption {
  tier: AiModelTier
  /** WebLLM prebuilt model_id, or 'chrome-builtin' for Chrome's LanguageModel API. */
  modelId: string
  label: string
  sizeLabel: string
  vramHint: string
  license: string
  description: string
}

export const AI_MODEL_OPTIONS: readonly AiModelOption[] = [
  {
    tier: 'compact',
    modelId: 'Qwen3-1.7B-q4f16_1-MLC',
    label: 'Compact (Qwen3 1.7B)',
    sizeLabel: '~1.0 GB',
    vramHint: '4 GB+ GPU',
    license: 'Apache-2.0',
    description: 'Fast download and quick generation on integrated GPUs and laptops.',
  },
]

/**
 * Models the builder no longer offers, kept so that a copy downloaded by an
 * earlier version can still be found and deleted from Settings. Qwen3 1.7B did
 * better than Qwen 2.5 1.5B on the benchmark. Qwen 2.5 3B is under the Qwen
 * Research License, which only allows non-commercial use.
 */
export const RETIRED_AI_MODELS = [
  {
    modelId: 'Qwen2.5-1.5B-Instruct-q4f16_1-MLC',
    label: 'Qwen 2.5 1.5B, no longer used',
    sizeLabel: '~1.0 GB',
  },
  {
    modelId: 'Qwen2.5-3B-Instruct-q4f16_1-MLC',
    label: 'Qwen 2.5 3B, no longer used',
    sizeLabel: '~1.9 GB',
  },
] as const

export type RetiredAiModel = (typeof RETIRED_AI_MODELS)[number]

export const BUILTIN_AI_OPTION: AiModelOption = {
  tier: 'builtin',
  modelId: 'chrome-builtin',
  label: 'Browser Built-in AI',
  sizeLabel: '0 MB',
  vramHint: 'Managed by browser',
  license: 'Browser built-in',
  description: 'Uses your browser’s built-in on-device language model with no extra download.',
}

export interface AiCapabilities {
  webgpu: boolean
  builtinAi: boolean
  reason?: string
}

/** Getting the model ready: its weights come from the network, or it moves onto the GPU. */
export interface AiLoadProgress {
  phase: 'download' | 'gpu'
  /** 0 to 1 within the phase. */
  progress: number
  /** How much has arrived, e.g. "412 MB". */
  detail?: string
}

export type RetryReason = 'unreadable' | 'misfit' | 'incomplete'

export interface GenerateRigParams {
  prompt: string
  library: readonly Tone3000LibraryEntry[]
  previousBlueprint?: RigBlueprint | null
  signal?: AbortSignal
  onProgress?: (p: AiLoadProgress) => void
  /** The model finished writing another block or scene. */
  onDesignStep?: (step: DesignStep) => void
  /** The first reply was unusable, did not fit the grid or left something out, and the model is asked again. */
  onRetry?: (reason: RetryReason) => void
}

export interface GenerateRigResult {
  blueprint: RigBlueprint
  warnings: string[]
}

export interface RigAiBackend {
  readonly kind: 'webllm' | 'builtin'
  ensureLoaded(
    modelId: string,
    onProgress?: (p: AiLoadProgress) => void,
    signal?: AbortSignal,
  ): Promise<void>
  generate(modelId: string, params: GenerateRigParams): Promise<GenerateRigResult>
  unload(): Promise<void>
  isCached(modelId: string): Promise<boolean>
  clearCache(modelId: string): Promise<void>
}

interface ChromeLanguageModelGlobal {
  availability?: () => Promise<string>
  create?: (options?: Record<string, unknown>) => Promise<{
    prompt: (input: string, options?: Record<string, unknown>) => Promise<string>
    destroy?: () => void
  }>
}

export function getChromeLanguageModel(): ChromeLanguageModelGlobal | null {
  const g = globalThis as unknown as { LanguageModel?: ChromeLanguageModelGlobal }
  return g.LanguageModel ?? null
}

/**
 * Checks whether the current browser / webview can run local AI rig generation.
 */
export async function detectAiCapabilities(): Promise<AiCapabilities> {
  const testBackend = (globalThis as { __openAxeAiTestBackend?: RigAiBackend })
    .__openAxeAiTestBackend
  if (testBackend) {
    return { webgpu: true, builtinAi: false }
  }

  let webgpu = false
  let reason: string | undefined

  if (typeof navigator !== 'undefined' && 'gpu' in navigator && navigator.gpu) {
    try {
      const adapter = await navigator.gpu.requestAdapter()
      webgpu = adapter !== null
      if (!webgpu) reason = 'No compatible WebGPU adapter was found on this device.'
    } catch {
      webgpu = false
      reason = 'WebGPU adapter initialization failed.'
    }
  } else {
    reason = 'This browser or webview does not expose WebGPU (navigator.gpu).'
  }

  let builtinAi = false
  const lm = getChromeLanguageModel()
  if (lm?.availability) {
    try {
      const status = await lm.availability()
      builtinAi = status === 'available' || status === 'downloadable'
    } catch {
      builtinAi = false
    }
  }

  return { webgpu, builtinAi, ...(reason && !webgpu && !builtinAi && { reason }) }
}
