import { Tone3000Library } from './library'
import { importToneModel, toneAssetId } from './importTone'
import type { Tone3000ToneSnapshot } from './library'
import type { Tone, Tone3000Model, Tone3000Slot } from './types'

export interface BulkDownloadResult {
  ok: number
  skipped: number
  failed: number
  errors: string[]
}

export interface BulkDownloadProgress {
  current: number
  total: number
  modelId: number
  modelName: string
  status: 'downloading' | 'done' | 'skipped' | 'failed'
}

export interface BulkDownloadOptions {
  tone: Tone | Tone3000ToneSnapshot
  models: Tone3000Model[]
  slot: Tone3000Slot
  onProgress?: (progress: BulkDownloadProgress) => void
  /** Stops before the next file. */
  signal?: AbortSignal | undefined
}

const RATE_LIMIT_DELAY_MS = 610

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

/**
 * Sequentially downloads every model file of a tone, skipping already cached ones.
 * Respects Tone3000's 100 req/min rate limit with a 610ms delay between downloads.
 * Returns { ok, skipped, failed } plus per-model error messages.
 */
export async function bulkDownloadToneModels(
  options: BulkDownloadOptions,
): Promise<BulkDownloadResult> {
  const { tone, models, slot, onProgress, signal } = options
  let ok = 0
  let skipped = 0
  let failed = 0
  const errors: string[] = []

  for (let i = 0; i < models.length; i++) {
    if (signal?.aborted) break
    const model = models[i]!
    const id = toneAssetId(slot, model.id)
    const progressBase = {
      current: i + 1,
      total: models.length,
      modelId: model.id,
      modelName: model.name,
    }

    const alreadyCached = await Tone3000Library.has(id)
    if (alreadyCached) {
      skipped++
      onProgress?.({ ...progressBase, status: 'skipped' })
      continue
    }

    onProgress?.({ ...progressBase, status: 'downloading' })

    try {
      await importToneModel(tone, model, slot)
      ok++
      onProgress?.({ ...progressBase, status: 'done' })
    } catch (err) {
      failed++
      const message = err instanceof Error ? err.message : String(err)
      errors.push(`${model.name}: ${message}`)
      onProgress?.({ ...progressBase, status: 'failed' })
    }

    if (i < models.length - 1 && !signal?.aborted) {
      await delay(RATE_LIMIT_DELAY_MS)
    }
  }

  return { ok, skipped, failed, errors }
}
