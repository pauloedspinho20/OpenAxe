import type {
  VisionBackend,
  VisionBackendOptions,
  VisionBackendStatus,
  VisionFrame,
  VisionTask,
} from './types'

interface PendingRequest<T> {
  resolve: (value: T) => void
  reject: (reason: Error) => void
}

const toStatus = (res: VisionBackendStatus): VisionBackendStatus => ({
  backend: res.backend,
  missingModels: res.missingModels ?? [],
  errors: res.errors ?? [],
})

/**
 * Worker-backed MediaPipe Tasks Vision backend (PRD §9 A1–A3).
 * Transfers `ImageBitmap` zero-copy to the module worker so inference never
 * blocks the main UI or audio thread.
 */
export class MediaPipeWorkerBackend implements VisionBackend {
  private worker: Worker | null = null
  private nextId = 1
  private pending = new Map<number, PendingRequest<unknown>>()

  async init(options: VisionBackendOptions): Promise<VisionBackendStatus> {
    if (typeof Worker === 'undefined') {
      return {
        backend: 'unavailable',
        missingModels: [],
        errors: ['This browser cannot run workers.'],
      }
    }
    this.dispose()
    const worker = new Worker(new URL('./visionWorker.ts', import.meta.url), { type: 'module' })
    this.worker = worker

    worker.onmessage = (
      event: MessageEvent<{ id?: number; ok?: boolean; error?: string } & Record<string, unknown>>,
    ) => {
      const data = event.data
      if (data.id === undefined) return
      const req = this.pending.get(data.id)
      if (!req) return
      this.pending.delete(data.id)
      if (data.ok === false) {
        req.reject(new Error(typeof data.error === 'string' ? data.error : 'Vision worker error'))
      } else {
        req.resolve(data)
      }
    }

    worker.onerror = (err) => {
      const error = new Error(err.message || 'Vision worker failed')
      for (const req of this.pending.values()) req.reject(error)
      this.pending.clear()
    }

    const res = await this.send<VisionBackendStatus>({
      type: 'init',
      tasks: options.tasks,
      wasmBaseUrl: options.wasmBaseUrl,
      modelsBaseUrl: options.modelsBaseUrl,
    })
    return toStatus(res)
  }

  async setTasks(tasks: VisionTask[]): Promise<VisionBackendStatus | null> {
    if (!this.worker) return null
    return toStatus(await this.send<VisionBackendStatus>({ type: 'setTasks', tasks }))
  }

  async detect(source: ImageBitmap, timestampMs: number): Promise<VisionFrame> {
    if (!this.worker) {
      source.close()
      return { timestampMs, hands: [], face: null, pose: null }
    }
    const res = await this.send<{ frame: VisionFrame }>(
      { type: 'detect', bitmap: source, timestampMs },
      [source],
    )
    return res.frame
  }

  dispose(): void {
    if (this.worker) {
      try {
        this.worker.postMessage({ type: 'dispose' })
      } catch {
        // Worker already terminated
      }
      this.worker.terminate()
      this.worker = null
    }
    const err = new Error('Vision backend disposed')
    for (const req of this.pending.values()) req.reject(err)
    this.pending.clear()
  }

  private send<T>(payload: Record<string, unknown>, transfer: Transferable[] = []): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      if (!this.worker) {
        reject(new Error('Vision worker not initialized'))
        return
      }
      const id = this.nextId++
      this.pending.set(id, {
        resolve: resolve as (v: unknown) => void,
        reject,
      })
      this.worker.postMessage({ ...payload, id }, transfer)
    })
  }
}
