import type { MLCEngineInterface } from '@mlc-ai/web-llm'
import { parseRigBlueprint, RIG_BLUEPRINT_JSON_SCHEMA } from './blueprint'
import {
  buildGenerateUserPrompt,
  buildRefineUserPrompt,
  buildRigSystemPrompt,
} from './catalogPrompt'
import type { AiLoadProgress, GenerateRigParams, GenerateRigResult, RigAiBackend } from './backend'

/** WebLLM reports its stages only as text, e.g. "Fetching param cache[3/38]: 412MB fetched. 40% completed". */
export function describeLoadReport(report: { progress: number; text: string }): AiLoadProgress {
  const fetched = /(\d+)MB fetched/.exec(report.text)
  if (fetched || report.text.startsWith('Start to fetch')) {
    return {
      phase: 'download',
      progress: report.progress,
      ...(fetched && { detail: `${fetched[1]} MB` }),
    }
  }
  return { phase: 'gpu', progress: report.progress }
}

const IDLE_UNLOAD_MS = 2 * 60 * 1000

/**
 * Lazy-loaded `@mlc-ai/web-llm` WebGPU backend running inside a dedicated Web Worker.
 * Automatically unloads VRAM after `IDLE_UNLOAD_MS` of inactivity so VISUALS and CAPTURE
 * never compete with an idle LLM for GPU memory.
 */
export class WebLlmRigBackend implements RigAiBackend {
  readonly kind = 'webllm' as const
  private engine: MLCEngineInterface | null = null
  private worker: Worker | null = null
  private loadedModelId: string | null = null
  private idleTimer: ReturnType<typeof setTimeout> | null = null
  /** Generations running or waiting; the model is only idle at zero. */
  private running = 0

  private clearIdleTimer(): void {
    if (this.idleTimer !== null) {
      clearTimeout(this.idleTimer)
      this.idleTimer = null
    }
  }

  private scheduleIdleUnload(): void {
    this.clearIdleTimer()
    this.idleTimer = setTimeout(() => {
      void this.unload()
    }, IDLE_UNLOAD_MS)
  }

  async ensureLoaded(
    modelId: string,
    onProgress?: (p: AiLoadProgress) => void,
    signal?: AbortSignal,
  ): Promise<void> {
    this.clearIdleTimer()
    if (signal?.aborted) throw new DOMException('Aborted', 'AbortError')

    if (this.engine && this.loadedModelId === modelId) {
      onProgress?.({ phase: 'gpu', progress: 1 })
      return
    }

    await this.unload()

    const webllm = await import('@mlc-ai/web-llm')
    if (signal?.aborted) throw new DOMException('Aborted', 'AbortError')

    const worker = new Worker(new URL('./webllmWorker.ts', import.meta.url), {
      type: 'module',
    })
    this.worker = worker

    // Stopping the worker leaves WebLLM's promise unsettled, so cancelling rejects here.
    let onAbort = () => {}
    const aborted = new Promise<never>((_, reject) => {
      onAbort = () => {
        void this.unload()
        reject(new DOMException('Aborted', 'AbortError'))
      }
    })
    signal?.addEventListener('abort', onAbort, { once: true })

    try {
      const engine = await Promise.race([
        webllm.CreateWebWorkerMLCEngine(worker, modelId, {
          initProgressCallback: (report) => {
            onProgress?.(describeLoadReport(report))
          },
        }),
        aborted,
      ])
      this.engine = engine
      this.loadedModelId = modelId
    } catch (err) {
      // A newer load may already have replaced this worker.
      if (this.worker === worker) await this.unload()
      throw err
    } finally {
      signal?.removeEventListener('abort', onAbort)
    }
  }

  async generate(modelId: string, params: GenerateRigParams): Promise<GenerateRigResult> {
    await this.ensureLoaded(modelId, params.onProgress, params.signal)
    const engine = this.engine
    if (!engine) throw new Error('WebLLM engine is not initialized')

    this.clearIdleTimer()
    const systemPrompt = buildRigSystemPrompt(params.library)
    const userPrompt = params.previousBlueprint
      ? buildRefineUserPrompt(params.previousBlueprint, params.prompt)
      : buildGenerateUserPrompt(params.prompt)

    const schemaStr = JSON.stringify(RIG_BLUEPRINT_JSON_SCHEMA)

    const runOnce = async (extraRepairNote?: string): Promise<string> => {
      if (params.signal?.aborted) throw new DOMException('Aborted', 'AbortError')
      const messages: Array<{ role: 'system' | 'user'; content: string }> = [
        { role: 'system', content: systemPrompt },
        {
          role: 'user',
          content: extraRepairNote ? `${userPrompt}\n\n${extraRepairNote}` : userPrompt,
        },
      ]
      const completion = await engine.chat.completions.create({
        messages,
        temperature: 0.35,
        max_tokens: 768,
        response_format: {
          type: 'json_object',
          schema: schemaStr,
        },
      })
      // An interrupted generation still resolves, with the text it had so far.
      if (params.signal?.aborted) throw new DOMException('Aborted', 'AbortError')
      return completion.choices[0]?.message?.content ?? ''
    }

    const interrupt = () => void engine.interruptGenerate()
    params.signal?.addEventListener('abort', interrupt, { once: true })
    this.running++
    try {
      const firstRaw = await runOnce()
      try {
        return parseRigBlueprint(firstRaw)
      } catch (firstErr) {
        // Retry once with an explicit repair hint
        params.onRetry?.()
        const retryRaw = await runOnce(
          `Your previous output was invalid (${firstErr instanceof Error ? firstErr.message : String(firstErr)}). Return ONLY valid RigBlueprint JSON.`,
        )
        return parseRigBlueprint(retryRaw)
      }
    } finally {
      params.signal?.removeEventListener('abort', interrupt)
      this.running--
      if (this.running === 0) this.scheduleIdleUnload()
    }
  }

  async unload(): Promise<void> {
    this.clearIdleTimer()
    const engine = this.engine
    const worker = this.worker
    this.engine = null
    this.worker = null
    this.loadedModelId = null
    if (engine) {
      await engine.unload().catch(() => undefined)
    }
    if (worker) {
      worker.terminate()
    }
  }

  async isCached(modelId: string): Promise<boolean> {
    try {
      const webllm = await import('@mlc-ai/web-llm')
      return await webllm.hasModelInCache(modelId)
    } catch {
      return false
    }
  }

  async clearCache(modelId: string): Promise<void> {
    if (this.loadedModelId === modelId) {
      await this.unload()
    }
    const webllm = await import('@mlc-ai/web-llm')
    await webllm.deleteModelAllInfoInCache(modelId)
  }
}
