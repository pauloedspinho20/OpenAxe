import {
  trainWaveNetCpu,
  type TrainCheckpoint,
  type TrainOptions,
  type TrainProgress,
  type TrainResult,
} from './cpuTrainer'
import { addNamLoudness } from './namLoudness'
import type { WaveNetConfig } from './wavenetConfig'
import { isWebGpuAvailable, trainWaveNetWebGpu } from './webgpuTrainer'
import type { WorkerOutboundMessage, WorkerStartMessage } from './trainerWorker'

export interface StartTrainingRequest {
  config: WaveNetConfig
  /** Networks trained alongside `config` (TrainOptions.companions). */
  companions?: WaveNetConfig[]
  input: Float32Array
  target: Float32Array
  epochs: number
  learningRate: number
  backend: 'auto' | 'webgpu' | 'cpu'
  /** NAM's standard loudness input (namLoudness.ts); when set, the result carries `namLoudness`. */
  loudnessInput?: Float32Array | null
  /** TrainOptions.mrstftWeight (0 or unset = off). */
  mrstftWeight?: number
  /** Cancel: the job rejects with an AbortError. */
  signal?: AbortSignal
  /** Stop early: the job resolves with the best epoch so far. */
  stopSignal?: AbortSignal
  resumeFrom?: TrainCheckpoint | null
  onCheckpoint?: (checkpoint: TrainCheckpoint) => void
  onProgress?: (progress: TrainProgress) => void
}

/**
 * Runs WaveNet training in a dedicated Web Worker when `Worker` is available,
 * falling back to direct async execution in headless/test environments.
 */
export async function runTrainingJob(req: StartTrainingRequest): Promise<TrainResult> {
  if (typeof Worker !== 'undefined') {
    return await new Promise<TrainResult>((resolve, reject) => {
      const worker = new Worker(new URL('./trainerWorker.ts', import.meta.url), {
        type: 'module',
      })

      const cleanup = () => {
        req.signal?.removeEventListener('abort', onAbort)
        req.stopSignal?.removeEventListener('abort', onStop)
        worker.terminate()
      }

      const onAbort = () => {
        worker.postMessage({ type: 'cancel' })
      }
      const onStop = () => {
        worker.postMessage({ type: 'stop' })
      }

      if (req.signal?.aborted) {
        cleanup()
        reject(new DOMException('Training cancelled', 'AbortError'))
        return
      }

      req.signal?.addEventListener('abort', onAbort, { once: true })
      if (req.stopSignal?.aborted) onStop()
      else req.stopSignal?.addEventListener('abort', onStop, { once: true })

      worker.onmessage = (event: MessageEvent<WorkerOutboundMessage>) => {
        const msg = event.data
        if (msg.type === 'progress') {
          req.onProgress?.(msg.progress)
        } else if (msg.type === 'checkpoint') {
          req.onCheckpoint?.(msg.checkpoint)
        } else if (msg.type === 'complete') {
          cleanup()
          resolve(msg.result)
        } else if (msg.type === 'error') {
          cleanup()
          if (msg.aborted) {
            reject(new DOMException('Training cancelled', 'AbortError'))
          } else {
            reject(new Error(msg.message))
          }
        }
      }

      worker.onerror = (err) => {
        cleanup()
        reject(new Error(err.message || 'Training worker failed'))
      }

      // Copy input/target before transferring so the caller keeps its buffers.
      const inputCopy = new Float32Array(req.input)
      const targetCopy = new Float32Array(req.target)
      const startMsg: WorkerStartMessage = {
        type: 'start',
        config: req.config,
        companions: req.companions ?? [],
        input: inputCopy,
        target: targetCopy,
        epochs: req.epochs,
        learningRate: req.learningRate,
        backend: req.backend,
        loudnessInput: req.loudnessInput ?? null,
        mrstftWeight: req.mrstftWeight ?? 0,
        resumeFrom: req.resumeFrom ?? null,
        wantCheckpoints: Boolean(req.onCheckpoint),
      }
      worker.postMessage(startMsg, [inputCopy.buffer, targetCopy.buffer])
    })
  }

  const useWebGpu =
    req.backend === 'webgpu' || (req.backend === 'auto' && (await isWebGpuAvailable()))

  const cpuOpts: TrainOptions = {
    config: req.config,
    companions: req.companions ?? [],
    input: req.input,
    target: req.target,
    epochs: req.epochs,
    learningRate: req.learningRate,
    mrstftWeight: req.mrstftWeight ?? 0,
    ...(req.signal ? { signal: req.signal } : {}),
    ...(req.stopSignal ? { stopSignal: req.stopSignal } : {}),
    ...(req.resumeFrom ? { resumeFrom: req.resumeFrom } : {}),
    ...(req.onCheckpoint ? { onCheckpoint: req.onCheckpoint } : {}),
    ...(req.onProgress ? { onProgress: req.onProgress } : {}),
  }

  const withLoudness = (result: TrainResult): TrainResult => {
    if (req.loudnessInput) {
      addNamLoudness(result, req.config, req.companions ?? [], req.loudnessInput)
    }
    return result
  }
  if (useWebGpu) {
    try {
      return withLoudness(await trainWaveNetWebGpu(cpuOpts))
    } catch (gpuErr) {
      if (req.backend === 'webgpu' || req.signal?.aborted) {
        throw gpuErr
      }
    }
  }
  return withLoudness(await trainWaveNetCpu(cpuOpts))
}
