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

export interface WorkerStartMessage {
  type: 'start'
  config: WaveNetConfig
  /** Networks trained alongside `config` (TrainOptions.companions). */
  companions: WaveNetConfig[]
  input: Float32Array
  target: Float32Array
  epochs: number
  learningRate: number
  backend: 'auto' | 'webgpu' | 'cpu'
  /** NAM's standard loudness input; when set, the result carries `namLoudness`. */
  loudnessInput: Float32Array | null
  /** TrainOptions.mrstftWeight (0 = off). */
  mrstftWeight: number
  /** Continue from this checkpoint (TrainOptions.resumeFrom). */
  resumeFrom: TrainCheckpoint | null
  /** Post a `checkpoint` message after every epoch. */
  wantCheckpoints: boolean
}

export interface WorkerCancelMessage {
  type: 'cancel'
}

/** End the run after the current window and keep its best epoch. */
export interface WorkerStopMessage {
  type: 'stop'
}

function checkpointBuffers(cp: TrainCheckpoint): ArrayBuffer[] {
  return cp.models.flatMap((m) =>
    [m.weights, m.m, m.v, m.bestWeights].map((a) => a.buffer as ArrayBuffer),
  )
}

export type WorkerOutboundMessage =
  | { type: 'progress'; progress: TrainProgress }
  | { type: 'checkpoint'; checkpoint: TrainCheckpoint }
  | { type: 'complete'; result: TrainResult }
  | { type: 'error'; message: string; aborted: boolean }

let activeController: AbortController | null = null
let activeStop: AbortController | null = null

self.onmessage = async (
  event: MessageEvent<WorkerStartMessage | WorkerCancelMessage | WorkerStopMessage>,
) => {
  const msg = event.data
  if (msg.type === 'cancel') {
    activeController?.abort()
    return
  }
  if (msg.type === 'stop') {
    activeStop?.abort()
    return
  }
  if (msg.type !== 'start') return

  activeController?.abort()
  const controller = new AbortController()
  activeController = controller
  const stop = new AbortController()
  activeStop = stop

  const postProgress = (progress: TrainProgress) => {
    const out: WorkerOutboundMessage = { type: 'progress', progress }
    self.postMessage(out)
  }
  const opts: TrainOptions = {
    config: msg.config,
    companions: msg.companions,
    input: msg.input,
    target: msg.target,
    epochs: msg.epochs,
    learningRate: msg.learningRate,
    mrstftWeight: msg.mrstftWeight,
    signal: controller.signal,
    stopSignal: stop.signal,
    ...(msg.resumeFrom ? { resumeFrom: msg.resumeFrom } : {}),
    ...(msg.wantCheckpoints
      ? {
          onCheckpoint: (checkpoint: TrainCheckpoint) => {
            const out: WorkerOutboundMessage = { type: 'checkpoint', checkpoint }
            self.postMessage(out, { transfer: checkpointBuffers(checkpoint) })
          },
        }
      : {}),
    onProgress: postProgress,
  }

  try {
    const useWebGpu =
      msg.backend === 'webgpu' || (msg.backend === 'auto' && (await isWebGpuAvailable()))

    let result: TrainResult
    if (useWebGpu) {
      try {
        result = await trainWaveNetWebGpu(opts)
      } catch (gpuErr) {
        if (msg.backend === 'webgpu' || controller.signal.aborted) {
          throw gpuErr
        }
        result = await trainWaveNetCpu(opts)
      }
    } else {
      result = await trainWaveNetCpu(opts)
    }

    if (msg.loudnessInput) addNamLoudness(result, msg.config, msg.companions, msg.loudnessInput)
    const out: WorkerOutboundMessage = { type: 'complete', result }
    self.postMessage(out, {
      transfer: [
        result.weights.buffer,
        result.validationInput.buffer,
        result.validationTarget.buffer,
        result.validationPred.buffer,
        ...(result.companions ?? []).map((c) => c.weights.buffer),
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
      activeStop = null
    }
  }
}
