import { trainWaveNetCpu, type TrainProgress, type TrainResult } from './cpuTrainer'
import { computeNamLoudnessMetadata } from './namLoudness'
import type { WaveNetConfig } from './wavenetConfig'
import { isWebGpuAvailable, trainWaveNetWebGpu } from './webgpuTrainer'
import type { WorkerOutboundMessage, WorkerStartMessage } from './trainerWorker'

export interface StartTrainingRequest {
  config: WaveNetConfig
  input: Float32Array
  target: Float32Array
  epochs: number
  learningRate: number
  backend: 'auto' | 'webgpu' | 'cpu'
  /** NAM's standard loudness input (namLoudness.ts); when set, the result carries `namLoudness`. */
  loudnessInput?: Float32Array | null
  signal?: AbortSignal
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
        worker.terminate()
      }

      const onAbort = () => {
        worker.postMessage({ type: 'cancel' })
      }

      if (req.signal?.aborted) {
        cleanup()
        reject(new DOMException('Training cancelled', 'AbortError'))
        return
      }

      req.signal?.addEventListener('abort', onAbort, { once: true })

      worker.onmessage = (event: MessageEvent<WorkerOutboundMessage>) => {
        const msg = event.data
        if (msg.type === 'progress') {
          req.onProgress?.(msg.progress)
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
        input: inputCopy,
        target: targetCopy,
        epochs: req.epochs,
        learningRate: req.learningRate,
        backend: req.backend,
        loudnessInput: req.loudnessInput ?? null,
      }
      worker.postMessage(startMsg, [inputCopy.buffer, targetCopy.buffer])
    })
  }

  const useWebGpu =
    req.backend === 'webgpu' || (req.backend === 'auto' && (await isWebGpuAvailable()))

  const cpuOpts = {
    config: req.config,
    input: req.input,
    target: req.target,
    epochs: req.epochs,
    learningRate: req.learningRate,
    ...(req.signal ? { signal: req.signal } : {}),
    ...(req.onProgress ? { onProgress: req.onProgress } : {}),
  }

  const withLoudness = (result: TrainResult): TrainResult => {
    if (req.loudnessInput) {
      result.namLoudness = computeNamLoudnessMetadata(req.config, result.weights, req.loudnessInput)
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
