import { trainWaveNetCpu, type TrainProgress, type TrainResult } from './cpuTrainer'
import { computeNamLoudnessMetadata } from './namLoudness'
import type { WaveNetConfig } from './wavenetConfig'
import { isWebGpuAvailable, trainWaveNetWebGpu } from './webgpuTrainer'

export interface WorkerStartMessage {
  type: 'start'
  config: WaveNetConfig
  input: Float32Array
  target: Float32Array
  epochs: number
  learningRate: number
  backend: 'auto' | 'webgpu' | 'cpu'
  /** NAM's standard loudness input; when set, the result carries `namLoudness`. */
  loudnessInput: Float32Array | null
}

export interface WorkerCancelMessage {
  type: 'cancel'
}

export type WorkerOutboundMessage =
  | { type: 'progress'; progress: TrainProgress }
  | { type: 'complete'; result: TrainResult }
  | { type: 'error'; message: string; aborted: boolean }

let activeController: AbortController | null = null

self.onmessage = async (event: MessageEvent<WorkerStartMessage | WorkerCancelMessage>) => {
  const msg = event.data
  if (msg.type === 'cancel') {
    activeController?.abort()
    return
  }
  if (msg.type !== 'start') return

  activeController?.abort()
  const controller = new AbortController()
  activeController = controller

  const postProgress = (progress: TrainProgress) => {
    const out: WorkerOutboundMessage = { type: 'progress', progress }
    self.postMessage(out)
  }

  try {
    const useWebGpu =
      msg.backend === 'webgpu' || (msg.backend === 'auto' && (await isWebGpuAvailable()))

    let result: TrainResult
    if (useWebGpu) {
      try {
        result = await trainWaveNetWebGpu({
          config: msg.config,
          input: msg.input,
          target: msg.target,
          epochs: msg.epochs,
          learningRate: msg.learningRate,
          signal: controller.signal,
          onProgress: postProgress,
        })
      } catch (gpuErr) {
        if (msg.backend === 'webgpu' || controller.signal.aborted) {
          throw gpuErr
        }
        result = await trainWaveNetCpu({
          config: msg.config,
          input: msg.input,
          target: msg.target,
          epochs: msg.epochs,
          learningRate: msg.learningRate,
          signal: controller.signal,
          onProgress: postProgress,
        })
      }
    } else {
      result = await trainWaveNetCpu({
        config: msg.config,
        input: msg.input,
        target: msg.target,
        epochs: msg.epochs,
        learningRate: msg.learningRate,
        signal: controller.signal,
        onProgress: postProgress,
      })
    }

    if (msg.loudnessInput) {
      result.namLoudness = computeNamLoudnessMetadata(msg.config, result.weights, msg.loudnessInput)
    }
    const out: WorkerOutboundMessage = { type: 'complete', result }
    self.postMessage(out, {
      transfer: [
        result.weights.buffer,
        result.validationInput.buffer,
        result.validationTarget.buffer,
        result.validationPred.buffer,
      ],
    })
  } catch (err) {
    const aborted =
      controller.signal.aborted || (err instanceof DOMException && err.name === 'AbortError')
    const out: WorkerOutboundMessage = {
      type: 'error',
      message: err instanceof Error ? err.message : String(err),
      aborted,
    }
    self.postMessage(out)
  } finally {
    if (activeController === controller) {
      activeController = null
    }
  }
}
