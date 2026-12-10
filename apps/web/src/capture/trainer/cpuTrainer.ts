import { splitTrainVal } from './dataSplit'
import { mrstftLoss } from './mrstft'
import type { NamLoudnessMetadata } from './namLoudness'
import {
  LEAKY_RELU_SLOPE,
  computeReceptiveField,
  computeWaveNetWeightLayout,
  headKernelSize,
  layerKernelSize,
  type WaveNetActivation,
  type WaveNetConfig,
} from './wavenetConfig'

/** The layer activation. tanh for A1, LeakyReLU(0.01) for A2. */
export function activate(kind: WaveNetActivation, z: number): number {
  return kind === 'Tanh' ? Math.tanh(z) : z > 0 ? z : LEAKY_RELU_SLOPE * z
}

/** d(activation)/dz, from the activation's output `a` (same sign as z for LeakyReLU). */
export function activationGrad(kind: WaveNetActivation, a: number): number {
  return kind === 'Tanh' ? 1 - a * a : a > 0 ? 1 : LEAKY_RELU_SLOPE
}

/** One network's training state after an epoch (see `TrainCheckpoint`). */
export interface ModelCheckpoint {
  weights: Float32Array
  /** Adam moments. */
  m: Float32Array
  v: Float32Array
  bestWeights: Float32Array
  bestValEsr: number
}

/** All a run needs to carry on after `epoch`, for the primary network then its companions. */
export interface TrainCheckpoint {
  epoch: number
  /** Adam steps taken so far. */
  step: number
  models: ModelCheckpoint[]
}

/** Checks a checkpoint fits these networks; throws a readable error otherwise. */
export function assertCheckpointFits(cp: TrainCheckpoint, configs: WaveNetConfig[]): void {
  const ok =
    cp.models.length === configs.length &&
    cp.models.every((m, i) => {
      const n = computeWaveNetWeightLayout(configs[i]!).totalParams
      return (
        m.weights.length === n && m.m.length === n && m.v.length === n && m.bestWeights.length === n
      )
    })
  if (!ok) throw new Error('The saved checkpoint does not match this architecture; start a new run')
}

/**
 * The effective weight of the MRSTFT term in our loss: ours is the MSE divided
 * by the training target's mean square (`errSq / lossDenom`), so NAM's
 * `mse + w · mrstft` becomes `errSq / lossDenom + w · mrstft / meanSq`.
 */
export function spectralLossWeight(
  mrstftWeight: number,
  lossDenom: number,
  scoredLen: number,
): number {
  return mrstftWeight > 0 ? (mrstftWeight * Math.max(1, scoredLen)) / lossDenom : 0
}

/** Per-epoch figures of one network. */
export interface ModelEpochMetrics {
  trainEsr: number
  valEsr: number
  bestValEsr: number
}

export interface TrainProgress {
  epoch: number
  totalEpochs: number
  trainEsr: number
  valEsr: number
  bestValEsr: number
  elapsedMs: number
  backend: 'webgpu' | 'cpu'
  /** The companion networks' figures, in `TrainOptions.companions` order. */
  companions?: ModelEpochMetrics[]
}

/** A companion network's trained result (see `TrainOptions.companions`). */
export interface CompanionResult {
  weights: Float32Array
  bestValEsr: number
  finalTrainEsr: number
  /** NAM loudness/gain of these weights, set by the training job like `TrainResult.namLoudness`. */
  namLoudness?: NamLoudnessMetadata | null
}

export interface TrainOptions {
  /** The primary network: its metrics drive the chart and its preview the A/B. */
  config: WaveNetConfig
  /**
   * Networks trained alongside the primary one on the same windows, each with
   * its own weights, Adam state, gradient clipping and best epoch: how NAM
   * trains A2-Lite and A2-Full together (a "packed" model).
   */
  companions?: WaveNetConfig[]
  input: Float32Array
  target: Float32Array
  epochs: number
  learningRate?: number
  dcLossWeight?: number
  chunkSize?: number
  batchChunksPerStep?: number
  /**
   * Weight of the multi-resolution STFT loss relative to the MSE, as NAM's
   * `mrstft_weight` (0.0005); 0 or unset trains on MSE (+ DC) alone.
   */
  mrstftWeight?: number
  /** Cancels: the run throws an AbortError and keeps nothing. */
  signal?: AbortSignal
  /** Stops early: the run ends after the current window and returns its best epoch so far. */
  stopSignal?: AbortSignal
  /** Continue a run from its last checkpoint (same audio, networks and settings). */
  resumeFrom?: TrainCheckpoint
  /** Called after every epoch with everything needed to resume after it. */
  onCheckpoint?: (checkpoint: TrainCheckpoint) => void
  onProgress?: (progress: TrainProgress) => void
}

export interface TrainResult {
  weights: Float32Array
  bestValEsr: number
  finalTrainEsr: number
  validationInput: Float32Array
  validationTarget: Float32Array
  validationPred: Float32Array
  /** True when the capture was too short for held-out validation (see dataSplit.ts). */
  validationOverlapsTraining: boolean
  /**
   * The epoch at which the loss stopped being finite, when training was cut
   * short; `weights` are then the best epoch before it. Null on a full run.
   */
  divergedAtEpoch: number | null
  /** The last epoch completed when `stopSignal` ended the run early, else null. */
  stoppedAtEpoch?: number | null
  /**
   * NAM-style `loudness`/`gain` metadata of the returned weights (see
   * namLoudness.ts); set by the training job when it was given NAM's
   * standard input, else absent.
   */
  namLoudness?: NamLoudnessMetadata | null
  backend: 'webgpu' | 'cpu'
  /** Results of `TrainOptions.companions`, in the same order. */
  companions?: CompanionResult[]
}

function createMulberry32(seed: number) {
  let a = seed >>> 0
  return () => {
    a |= 0
    a = (a + 0x6d2b79f5) | 0
    let t = Math.imul(a ^ (a >>> 15), 1 | a)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

export function initWaveNetWeights(config: WaveNetConfig, seed = 42): Float32Array {
  const layout = computeWaveNetWeightLayout(config)
  const weights = new Float32Array(layout.totalParams)
  const rand = createMulberry32(seed)

  const fillXavier = (offset: number, len: number, fanIn: number) => {
    const bound = Math.sqrt(1.0 / Math.max(1, fanIn))
    for (let i = 0; i < len; i++) {
      weights[offset + i] = (rand() * 2 - 1) * bound
    }
  }

  for (let a = 0; a < config.layers.length; a++) {
    const arr = config.layers[a]!
    const arrLayout = layout.arrays[a]!
    fillXavier(arrLayout.rechannelWeight, arrLayout.rechannelWeightLen, arr.input_size)

    for (let l = 0; l < arr.dilations.length; l++) {
      const layerLayout = arrLayout.layers[l]!
      fillXavier(
        layerLayout.convWeight,
        layerLayout.convWeightLen,
        arr.channels * layerKernelSize(arr, l),
      )
      // convBias initialized to 0
      fillXavier(layerLayout.inputMixinWeight, layerLayout.inputMixinWeightLen, arr.condition_size)
      fillXavier(layerLayout.layer1x1Weight, layerLayout.layer1x1WeightLen, arr.channels)
      // layer1x1Bias initialized to 0
    }

    fillXavier(
      arrLayout.headRechannelWeight,
      arrLayout.headRechannelWeightLen,
      arr.channels * headKernelSize(arr),
    )
  }

  weights[layout.headScaleOffset] = config.head_scale
  return weights
}

function forwardConv1x1(
  input: Float32Array,
  inCh: number,
  outCh: number,
  T: number,
  weights: Float32Array,
  wOff: number,
  bOff: number,
  hasBias: boolean,
  out: Float32Array,
) {
  for (let o = 0; o < outCh; o++) {
    const bias = hasBias ? weights[bOff + o]! : 0
    const outRow = o * T
    for (let t = 0; t < T; t++) {
      out[outRow + t] = bias
    }
    const wRow = wOff + o * inCh
    for (let i = 0; i < inCh; i++) {
      const w = weights[wRow + i]!
      const inRow = i * T
      for (let t = 0; t < T; t++) {
        out[outRow + t]! += w * input[inRow + t]!
      }
    }
  }
}

/**
 * The head conv: causal, dilation 1, `K` taps over the summed layer outputs.
 * NAM's weight order is out, in, tap (`(o * inCh + i) * K + k`), with tap
 * `K - 1` on the current sample. K = 1 is the classic 1x1 head.
 */
function forwardHeadConv(
  input: Float32Array,
  inCh: number,
  outCh: number,
  K: number,
  T: number,
  weights: Float32Array,
  wOff: number,
  bOff: number,
  hasBias: boolean,
  out: Float32Array,
) {
  if (K === 1) {
    forwardConv1x1(input, inCh, outCh, T, weights, wOff, bOff, hasBias, out)
    return
  }
  for (let o = 0; o < outCh; o++) {
    const bias = hasBias ? weights[bOff + o]! : 0
    const outRow = o * T
    for (let t = 0; t < T; t++) out[outRow + t] = bias
    for (let i = 0; i < inCh; i++) {
      const inRow = i * T
      const wBase = wOff + (o * inCh + i) * K
      for (let k = 0; k < K; k++) {
        const w = weights[wBase + k]!
        const shift = K - 1 - k
        for (let t = shift; t < T; t++) {
          out[outRow + t]! += w * input[inRow + t - shift]!
        }
      }
    }
  }
}

export function forwardWaveNetCpu(
  config: WaveNetConfig,
  flatWeights: Float32Array,
  input: Float32Array,
): Float32Array {
  const T = input.length
  const layout = computeWaveNetWeightLayout(config)
  let layerInput = input
  let prevHead: Float32Array | null = null

  for (let a = 0; a < config.layers.length; a++) {
    const arr = config.layers[a]!
    const arrLayout = layout.arrays[a]!
    const C = arr.channels

    const rechannelOut = new Float32Array(C * T)
    forwardConv1x1(
      layerInput,
      arr.input_size,
      C,
      T,
      flatWeights,
      arrLayout.rechannelWeight,
      0,
      false,
      rechannelOut,
    )

    const headAcc = prevHead ? new Float32Array(prevHead) : new Float32Array(C * T)
    let x = rechannelOut

    for (let l = 0; l < arr.dilations.length; l++) {
      const d = arr.dilations[l]!
      const K = layerKernelSize(arr, l)
      const layerLayout = arrLayout.layers[l]!
      const act = new Float32Array(C * T)
      const nextX = new Float32Array(C * T)

      for (let o = 0; o < C; o++) {
        const bias = flatWeights[layerLayout.convBias + o]!
        const mixW = flatWeights[layerLayout.inputMixinWeight + o]!
        const row = o * T
        for (let t = 0; t < T; t++) {
          let z = bias + mixW * input[t]!
          const wBase = layerLayout.convWeight + o * C * K
          for (let i = 0; i < C; i++) {
            const inRow = i * T
            const wiBase = wBase + i * K
            for (let k = 0; k < K; k++) {
              const srcT = t - (K - 1 - k) * d
              if (srcT >= 0) {
                z += flatWeights[wiBase + k]! * x[inRow + srcT]!
              }
            }
          }
          const aVal = activate(arr.activation, z)
          act[row + t] = aVal
          headAcc[row + t]! += aVal
        }
      }

      forwardConv1x1(
        act,
        C,
        C,
        T,
        flatWeights,
        layerLayout.layer1x1Weight,
        layerLayout.layer1x1Bias,
        true,
        nextX,
      )
      for (let idx = 0; idx < C * T; idx++) {
        nextX[idx]! += x[idx]!
      }
      x = nextX
    }

    const headOut = new Float32Array(arr.head_size * T)
    forwardHeadConv(
      headAcc,
      C,
      arr.head_size,
      headKernelSize(arr),
      T,
      flatWeights,
      arrLayout.headRechannelWeight,
      arrLayout.headRechannelBias,
      arr.head_bias,
      headOut,
    )

    layerInput = x
    prevHead = headOut
  }

  const out = new Float32Array(T)
  if (prevHead) {
    for (let t = 0; t < T; t++) {
      out[t] = config.head_scale * prevHead[t]!
    }
  }
  return out
}

export function computeEsrAndDcLoss(
  target: Float32Array,
  pred: Float32Array,
  startIdx: number,
  dcWeight = 0.001,
  lossDenom?: number,
): { esr: number; dcLoss: number; totalLoss: number } {
  const T = target.length
  const s = Math.max(0, Math.min(startIdx, T))
  const n = Math.max(1, T - s)
  let errSq = 0
  let targetSq = 0
  let errSum = 0
  for (let t = s; t < T; t++) {
    const diff = pred[t]! - target[t]!
    errSq += diff * diff
    targetSq += target[t]! * target[t]!
    errSum += diff
  }
  const esr = errSq / (targetSq + 1e-5)
  const lossTerm = lossDenom !== undefined ? errSq / lossDenom : esr
  const meanErr = errSum / n
  const dcLoss = meanErr * meanErr
  return { esr, dcLoss, totalLoss: lossTerm + dcWeight * dcLoss }
}

interface ArrayCache {
  arrayInput: Float32Array
  rechannelOut: Float32Array
  layerInputs: Float32Array[]
  layerActs: Float32Array[]
  headAcc: Float32Array
  layerOutput: Float32Array
  headOutput: Float32Array
}

export function forwardAndBackwardCpu(
  config: WaveNetConfig,
  flatWeights: Float32Array,
  input: Float32Array,
  target: Float32Array,
  startIdx: number,
  dcWeight = 0.001,
  /**
   * Fixed loss denominator. When given, the error term is `errSq / lossDenom`
   * (a normalised MSE) instead of this window's own ESR, so quiet windows do
   * not get outsized gradients. See `computeLossDenominator`.
   */
  lossDenom?: number,
  /** Weight of the MRSTFT term in this loss (see `spectralLossWeight`); 0 = none. */
  spectralWeight = 0,
): { loss: number; esr: number; errSq: number; targetSq: number; grads: Float32Array } {
  const T = input.length
  const layout = computeWaveNetWeightLayout(config)
  const grads = new Float32Array(layout.totalParams)
  const caches: ArrayCache[] = []

  let curLayerIn = input
  let prevHead: Float32Array | null = null

  // ── Forward with cached activations ────────────────────────────────────
  for (let a = 0; a < config.layers.length; a++) {
    const arr = config.layers[a]!
    const arrLayout = layout.arrays[a]!
    const C = arr.channels

    const rechannelOut = new Float32Array(C * T)
    forwardConv1x1(
      curLayerIn,
      arr.input_size,
      C,
      T,
      flatWeights,
      arrLayout.rechannelWeight,
      0,
      false,
      rechannelOut,
    )

    const headAcc = prevHead ? new Float32Array(prevHead) : new Float32Array(C * T)
    const layerInputs: Float32Array[] = []
    const layerActs: Float32Array[] = []
    let x = rechannelOut

    for (let l = 0; l < arr.dilations.length; l++) {
      const d = arr.dilations[l]!
      const K = layerKernelSize(arr, l)
      const layerLayout = arrLayout.layers[l]!
      layerInputs.push(x)
      const act = new Float32Array(C * T)
      const nextX = new Float32Array(C * T)

      for (let o = 0; o < C; o++) {
        const bias = flatWeights[layerLayout.convBias + o]!
        const mixW = flatWeights[layerLayout.inputMixinWeight + o]!
        const row = o * T
        for (let t = 0; t < T; t++) {
          let z = bias + mixW * input[t]!
          const wBase = layerLayout.convWeight + o * C * K
          for (let i = 0; i < C; i++) {
            const inRow = i * T
            const wiBase = wBase + i * K
            for (let k = 0; k < K; k++) {
              const srcT = t - (K - 1 - k) * d
              if (srcT >= 0) {
                z += flatWeights[wiBase + k]! * x[inRow + srcT]!
              }
            }
          }
          const aVal = activate(arr.activation, z)
          act[row + t] = aVal
          headAcc[row + t]! += aVal
        }
      }
      layerActs.push(act)

      forwardConv1x1(
        act,
        C,
        C,
        T,
        flatWeights,
        layerLayout.layer1x1Weight,
        layerLayout.layer1x1Bias,
        true,
        nextX,
      )
      for (let idx = 0; idx < C * T; idx++) {
        nextX[idx]! += x[idx]!
      }
      x = nextX
    }

    const headOutput = new Float32Array(arr.head_size * T)
    forwardHeadConv(
      headAcc,
      C,
      arr.head_size,
      headKernelSize(arr),
      T,
      flatWeights,
      arrLayout.headRechannelWeight,
      arrLayout.headRechannelBias,
      arr.head_bias,
      headOutput,
    )

    caches.push({
      arrayInput: curLayerIn,
      rechannelOut,
      layerInputs,
      layerActs,
      headAcc,
      layerOutput: x,
      headOutput,
    })

    curLayerIn = x
    prevHead = headOutput
  }

  // ── Loss & output gradient ─────────────────────────────────────────────
  const pred = new Float32Array(T)
  if (prevHead) {
    for (let t = 0; t < T; t++) {
      pred[t] = config.head_scale * prevHead[t]!
    }
  }

  const s = Math.max(0, Math.min(startIdx, T))
  const n = Math.max(1, T - s)
  let errSq = 0
  let targetSq = 0
  let errSum = 0
  for (let t = s; t < T; t++) {
    const diff = pred[t]! - target[t]!
    errSq += diff * diff
    targetSq += target[t]! * target[t]!
    errSum += diff
  }
  const esr = errSq / (targetSq + 1e-5)
  const denom = lossDenom ?? targetSq + 1e-5
  const meanErr = errSum / n
  const dcLoss = meanErr * meanErr
  let loss = errSq / denom + dcWeight * dcLoss

  let dHeadOut = new Float32Array(T)
  const invDenom2 = 2.0 / denom
  const dcScale2 = dcWeight * (2.0 / n) * meanErr
  for (let t = s; t < T; t++) {
    const diff = pred[t]! - target[t]!
    dHeadOut[t] = config.head_scale * (invDenom2 * diff + dcScale2)
  }
  if (spectralWeight > 0) {
    const dPred = new Float32Array(T)
    loss += spectralWeight * mrstftLoss(pred, target, s, dPred, spectralWeight)
    for (let t = s; t < T; t++) dHeadOut[t]! += config.head_scale * dPred[t]!
  }

  let dLayerOut = new Float32Array(caches[caches.length - 1]!.layerOutput.length)

  // ── Backward across LayerArrays ────────────────────────────────────────
  for (let a = config.layers.length - 1; a >= 0; a--) {
    const arr = config.layers[a]!
    const arrLayout = layout.arrays[a]!
    const cache = caches[a]!
    const C = arr.channels
    const HK = headKernelSize(arr)

    // Backprop _head_rechannel (a causal conv of HK taps; HK = 1 is a 1x1)
    const dHeadAcc = new Float32Array(C * T)
    for (let o = 0; o < arr.head_size; o++) {
      const dRow = o * T
      if (arr.head_bias) {
        let bGrad = 0
        for (let t = 0; t < T; t++) bGrad += dHeadOut[dRow + t]!
        grads[arrLayout.headRechannelBias + o]! += bGrad
      }
      for (let i = 0; i < C; i++) {
        const inRow = i * T
        for (let k = 0; k < HK; k++) {
          const wIdx = arrLayout.headRechannelWeight + (o * C + i) * HK + k
          const w = flatWeights[wIdx]!
          const shift = HK - 1 - k
          let wGrad = 0
          for (let t = shift; t < T; t++) {
            const dy = dHeadOut[dRow + t]!
            wGrad += dy * cache.headAcc[inRow + t - shift]!
            dHeadAcc[inRow + t - shift]! += w * dy
          }
          grads[wIdx]! += wGrad
        }
      }
    }

    let dX = dLayerOut

    for (let l = arr.dilations.length - 1; l >= 0; l--) {
      const d = arr.dilations[l]!
      const K = layerKernelSize(arr, l)
      const layerLayout = arrLayout.layers[l]!
      const xIn = cache.layerInputs[l]!
      const act = cache.layerActs[l]!

      const dAct = new Float32Array(dHeadAcc)
      for (let o = 0; o < C; o++) {
        const dRow = o * T
        let bGrad = 0
        for (let t = 0; t < T; t++) bGrad += dX[dRow + t]!
        grads[layerLayout.layer1x1Bias + o]! += bGrad

        for (let i = 0; i < C; i++) {
          const wIdx = layerLayout.layer1x1Weight + o * C + i
          const w = flatWeights[wIdx]!
          const actRow = i * T
          let wGrad = 0
          for (let t = 0; t < T; t++) {
            const dy = dX[dRow + t]!
            wGrad += dy * act[actRow + t]!
            dAct[actRow + t]! += w * dy
          }
          grads[wIdx]! += wGrad
        }
      }

      // Activation derivative, from the cached activation output
      const dZ = new Float32Array(C * T)
      for (let idx = 0; idx < C * T; idx++) {
        dZ[idx] = dAct[idx]! * activationGrad(arr.activation, act[idx]!)
      }

      // Residual skip: dNextX starts with dX
      const dNextX = new Float32Array(dX)

      for (let o = 0; o < C; o++) {
        const dzRow = o * T
        let convBGrad = 0
        let mixWGrad = 0
        for (let t = 0; t < T; t++) {
          const dzVal = dZ[dzRow + t]!
          convBGrad += dzVal
          mixWGrad += dzVal * input[t]!
        }
        grads[layerLayout.convBias + o]! += convBGrad
        grads[layerLayout.inputMixinWeight + o]! += mixWGrad

        const wBase = layerLayout.convWeight + o * C * K
        for (let i = 0; i < C; i++) {
          const inRow = i * T
          const wiBase = wBase + i * K
          for (let k = 0; k < K; k++) {
            const shift = (K - 1 - k) * d
            const wIdx = wiBase + k
            const w = flatWeights[wIdx]!
            let wGrad = 0
            for (let t = shift; t < T; t++) {
              const dzVal = dZ[dzRow + t]!
              const u = t - shift
              wGrad += dzVal * xIn[inRow + u]!
              dNextX[inRow + u]! += w * dzVal
            }
            grads[wIdx]! += wGrad
          }
        }
      }

      dX = dNextX
    }

    // Backprop _rechannel
    const dPrevLayerOut = a > 0 ? new Float32Array(arr.input_size * T) : null
    for (let o = 0; o < C; o++) {
      const dRow = o * T
      for (let i = 0; i < arr.input_size; i++) {
        const wIdx = arrLayout.rechannelWeight + o * arr.input_size + i
        const inRow = i * T
        let wGrad = 0
        if (dPrevLayerOut) {
          const w = flatWeights[wIdx]!
          for (let t = 0; t < T; t++) {
            const dy = dX[dRow + t]!
            wGrad += dy * cache.arrayInput[inRow + t]!
            dPrevLayerOut[inRow + t]! += w * dy
          }
        } else {
          for (let t = 0; t < T; t++) {
            wGrad += dX[dRow + t]! * cache.arrayInput[inRow + t]!
          }
        }
        grads[wIdx]! += wGrad
      }
    }

    if (a > 0) {
      dLayerOut = dPrevLayerOut!
      dHeadOut = dHeadAcc
    }
  }

  return { loss, esr, errSq, targetSq, grads }
}

/** Number of training windows averaged into one optimiser step by default. */
export const DEFAULT_BATCH_CHUNKS = 4

/**
 * Rejects audio with NaN/Inf samples before training: one such sample makes
 * every gradient that touches it NaN, and Adam then spreads it to all weights.
 */
export function assertFiniteAudio(input: Float32Array, target: Float32Array): void {
  for (const [name, buf] of [
    ['input', input],
    ['output', target],
  ] as const) {
    for (let i = 0; i < buf.length; i++) {
      if (!Number.isFinite(buf[i]!)) {
        throw new Error(
          `The captured ${name} audio has an invalid (NaN or infinite) sample at ${i}; re-record or re-import it.`,
        )
      }
    }
  }
}

export class TrainingDivergedError extends Error {
  constructor(epoch: number) {
    super(
      `Training diverged at epoch ${epoch} (the loss is no longer a finite number) before any ` +
        'epoch produced a usable model. Lower the learning rate and try again.',
    )
    this.name = 'TrainingDivergedError'
  }
}

/**
 * Called after each epoch. Once the loss is non-finite the weights are
 * garbage and every later epoch would be too, so training stops: with an
 * earlier good epoch it returns 'stop' (keep the best weights), otherwise it
 * throws TrainingDivergedError.
 */
export function checkEpochFinite(
  epoch: number,
  trainEsr: number,
  valEsr: number,
  bestValEsr: number,
): 'ok' | 'stop' {
  if (Number.isFinite(trainEsr) && Number.isFinite(valEsr)) return 'ok'
  if (Number.isFinite(bestValEsr)) return 'stop'
  throw new TrainingDivergedError(epoch)
}

export interface TrainingWindowPlan {
  /** Samples of history before the first output with a complete receptive field. */
  warmup: number
  /** Scored samples per window (also the stride between windows). */
  effectiveChunk: number
  /** Total samples per window: `warmup + effectiveChunk`. */
  windowTotal: number
  /** First scored index inside a window; always `warmup`. */
  evalStart: number
}

/**
 * Sizes the training windows so the loss only scores outputs whose whole
 * receptive field lies inside the window — the only outputs the model ever
 * produces at inference. Throws when the audio is too short for that.
 */
export function planTrainingWindows(
  config: WaveNetConfig,
  trainLen: number,
  chunkSize: number,
): TrainingWindowPlan {
  const warmup = computeReceptiveField(config) - 1
  const minChunk = 512
  if (trainLen < warmup + minChunk) {
    throw new Error(
      `Aligned audio is too short to train this architecture: the training split needs at least ${warmup + minChunk} samples (receptive field ${warmup + 1} + ${minChunk}), got ${trainLen}. Record a longer capture or pick a smaller architecture.`,
    )
  }
  const effectiveChunk = Math.max(minChunk, Math.min(chunkSize, trainLen - warmup))
  return { warmup, effectiveChunk, windowTotal: effectiveChunk + warmup, evalStart: warmup }
}

/**
 * Window start positions for one epoch: a grid with stride `stride`, shifted by
 * a random offset so successive epochs see different window boundaries, then
 * shuffled.
 */
export function epochWindowStarts(
  trainLen: number,
  windowTotal: number,
  stride: number,
  rand: () => number,
): number[] {
  const slack = Math.max(0, trainLen - windowTotal)
  const offset = Math.floor(rand() * Math.min(stride, slack + 1))
  const starts: number[] = []
  for (let pos = offset; pos + windowTotal <= trainLen; pos += stride) starts.push(pos)
  if (starts.length === 0) starts.push(0)
  for (let i = starts.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1))
    const tmp = starts[i]!
    starts[i] = starts[j]!
    starts[j] = tmp
  }
  return starts
}

/**
 * Loss denominator shared by every window: the scored length times the mean
 * power of the whole training target. The error term `errSq / denom` is then
 * an MSE normalised to the capture's level (≈ ESR on average) instead of each
 * window's own ESR, which blows up on silent or decaying windows.
 */
export function computeLossDenominator(trainTarget: Float32Array, scoredLen: number): number {
  let sq = 0
  for (let i = 0; i < trainTarget.length; i++) sq += trainTarget[i]! * trainTarget[i]!
  const meanSq = trainTarget.length > 0 ? sq / trainTarget.length : 0
  return Math.max(1, scoredLen) * Math.max(meanSq, 1e-8)
}

/** The receptive field the training windows must cover: the largest of all networks. */
export function jointReceptiveField(configs: WaveNetConfig[]): number {
  return Math.max(...configs.map(computeReceptiveField))
}

/** The config with the largest receptive field, for `planTrainingWindows`. */
export function widestConfig(configs: WaveNetConfig[]): WaveNetConfig {
  return configs.reduce((a, b) => (computeReceptiveField(b) > computeReceptiveField(a) ? b : a))
}

/** Adam moments, best weights and running figures of one network being trained. */
interface CpuModelState {
  config: WaveNetConfig
  headScaleOffset: number
  weights: Float32Array
  bestWeights: Float32Array
  m: Float32Array
  v: Float32Array
  batchGrads: Float32Array
  bestValEsr: number
  finalTrainEsr: number
  epochErrSq: number
  epochTargetSq: number
  lastValEsr: number
}

export async function trainWaveNetCpu(options: TrainOptions): Promise<TrainResult> {
  const {
    config,
    companions = [],
    input,
    target,
    epochs,
    learningRate = 0.004,
    dcLossWeight = 0.001,
    chunkSize = 4096,
    batchChunksPerStep = DEFAULT_BATCH_CHUNKS,
    mrstftWeight = 0,
    signal,
    stopSignal,
    resumeFrom,
    onCheckpoint,
    onProgress,
  } = options

  const allConfigs = [config, ...companions]
  if (resumeFrom) assertCheckpointFits(resumeFrom, allConfigs)
  const rf = jointReceptiveField(allConfigs)
  const { trainIn, trainOut, valIn, valOut, validationOverlapsTraining } = splitTrainVal(
    input,
    target,
    rf,
  )
  const trainLen = trainIn.length
  const { warmup, effectiveChunk, windowTotal, evalStart } = planTrainingWindows(
    widestConfig(allConfigs),
    trainLen,
    chunkSize,
  )
  assertFiniteAudio(input, target)
  const lossDenom = computeLossDenominator(trainOut, windowTotal - evalStart)
  const spectralWeight = spectralLossWeight(mrstftWeight, lossDenom, windowTotal - evalStart)
  const batchSize = Math.max(1, Math.floor(batchChunksPerStep))
  let divergedAtEpoch: number | null = null
  let stoppedAtEpoch: number | null = null

  const models: CpuModelState[] = allConfigs.map((cfg, i) => {
    const saved = resumeFrom?.models[i]
    const weights = saved ? new Float32Array(saved.weights) : initWaveNetWeights(cfg, 42)
    return {
      config: cfg,
      headScaleOffset: computeWaveNetWeightLayout(cfg).headScaleOffset,
      weights,
      bestWeights: new Float32Array(saved?.bestWeights ?? weights),
      m: saved ? new Float32Array(saved.m) : new Float32Array(weights.length),
      v: saved ? new Float32Array(saved.v) : new Float32Array(weights.length),
      batchGrads: new Float32Array(weights.length),
      bestValEsr: saved?.bestValEsr ?? Infinity,
      finalTrainEsr: 1.0,
      epochErrSq: 0,
      epochTargetSq: 0,
      lastValEsr: Infinity,
    }
  })
  const primary = models[0]!

  const rand = createMulberry32(1337)
  const beta1 = 0.9
  const beta2 = 0.999
  const eps = 1e-8
  let step = resumeFrom?.step ?? 0
  const firstEpoch = (resumeFrom?.epoch ?? 0) + 1
  // Replay the window shuffles of the epochs already done, so a resumed run
  // sees the same windows it would have without the break.
  for (let e = 1; e < firstEpoch; e++) {
    epochWindowStarts(trainLen, windowTotal, effectiveChunk, rand)
  }
  const t0 = performance.now()

  epochs: for (let epoch = firstEpoch; epoch <= epochs; epoch++) {
    if (signal?.aborted) {
      throw new DOMException('Training cancelled', 'AbortError')
    }
    if (stopSignal?.aborted) {
      stoppedAtEpoch = epoch - 1
      break
    }

    const order = epochWindowStarts(trainLen, windowTotal, effectiveChunk, rand)
    const lr = learningRate * Math.pow(0.993, epoch - 1)
    for (const mdl of models) {
      mdl.epochErrSq = 0
      mdl.epochTargetSq = 0
    }

    for (let b = 0; b < order.length; b += batchSize) {
      if (signal?.aborted) {
        throw new DOMException('Training cancelled', 'AbortError')
      }
      if (stopSignal?.aborted) {
        // The epoch is unfinished and unscored: keep the best of the earlier ones.
        stoppedAtEpoch = epoch - 1
        break epochs
      }
      const batch = order.slice(b, b + batchSize)
      step += 1
      const b1Corr = 1 - Math.pow(beta1, step)
      const b2Corr = 1 - Math.pow(beta2, step)

      for (const mdl of models) {
        const { weights, batchGrads, m, v } = mdl
        batchGrads.fill(0)
        for (const start of batch) {
          const chunkIn = trainIn.subarray(start, start + windowTotal)
          const chunkOut = trainOut.subarray(start, start + windowTotal)
          const { errSq, targetSq, grads } = forwardAndBackwardCpu(
            mdl.config,
            weights,
            chunkIn,
            chunkOut,
            evalStart,
            dcLossWeight,
            lossDenom,
            spectralWeight,
          )
          mdl.epochErrSq += errSq
          mdl.epochTargetSq += targetSq
          for (let i = 0; i < grads.length; i++) batchGrads[i]! += grads[i]!
        }

        // Mean over the batch, then global gradient norm clip to 1.0 (head_scale frozen)
        const invBatch = 1 / batch.length
        batchGrads[mdl.headScaleOffset] = 0
        let normSq = 0
        for (let i = 0; i < batchGrads.length; i++) {
          batchGrads[i]! *= invBatch
          normSq += batchGrads[i]! * batchGrads[i]!
        }
        const norm = Math.sqrt(normSq)
        const clipScale = norm > 1.0 ? 1.0 / norm : 1.0

        for (let i = 0; i < weights.length; i++) {
          if (i === mdl.headScaleOffset) continue
          const g = batchGrads[i]! * clipScale
          const mNew = beta1 * m[i]! + (1 - beta1) * g
          const vNew = beta2 * v[i]! + (1 - beta2) * g * g
          m[i] = mNew
          v[i] = vNew
          const mHat = mNew / b1Corr
          const vHat = vNew / b2Corr
          weights[i]! -= (lr * mHat) / (Math.sqrt(vHat) + eps)
        }
      }

      await new Promise((r) => setTimeout(r, 0))
    }

    let stop = false
    for (const mdl of models) {
      mdl.finalTrainEsr = mdl.epochErrSq / (mdl.epochTargetSq + 1e-5)
      const valPred = forwardWaveNetCpu(mdl.config, mdl.weights, valIn)
      mdl.lastValEsr = computeEsrAndDcLoss(valOut, valPred, warmup, dcLossWeight).esr
      if (checkEpochFinite(epoch, mdl.finalTrainEsr, mdl.lastValEsr, mdl.bestValEsr) === 'stop') {
        stop = true
      } else if (mdl.lastValEsr < mdl.bestValEsr) {
        mdl.bestValEsr = mdl.lastValEsr
        mdl.bestWeights.set(mdl.weights)
      }
    }
    if (stop) {
      divergedAtEpoch = epoch
      break
    }

    onProgress?.({
      epoch,
      totalEpochs: epochs,
      trainEsr: primary.finalTrainEsr,
      valEsr: primary.lastValEsr,
      bestValEsr: primary.bestValEsr,
      elapsedMs: performance.now() - t0,
      backend: 'cpu',
      ...(models.length > 1
        ? {
            companions: models.slice(1).map((mdl) => ({
              trainEsr: mdl.finalTrainEsr,
              valEsr: mdl.lastValEsr,
              bestValEsr: mdl.bestValEsr,
            })),
          }
        : {}),
    })
    onCheckpoint?.({
      epoch,
      step,
      models: models.map((mdl) => ({
        weights: new Float32Array(mdl.weights),
        m: new Float32Array(mdl.m),
        v: new Float32Array(mdl.v),
        bestWeights: new Float32Array(mdl.bestWeights),
        bestValEsr: mdl.bestValEsr,
      })),
    })

    await new Promise((r) => setTimeout(r, 0))
  }

  if (!Number.isFinite(primary.bestValEsr)) {
    // Stopped before any epoch finished: nothing to keep.
    throw new DOMException('Training stopped before the first epoch finished', 'AbortError')
  }
  const bestValPred = forwardWaveNetCpu(config, primary.bestWeights, valIn)
  return {
    weights: primary.bestWeights,
    bestValEsr: primary.bestValEsr,
    finalTrainEsr: primary.finalTrainEsr,
    validationInput: valIn.slice(warmup),
    validationTarget: valOut.slice(warmup),
    validationPred: bestValPred.slice(warmup),
    validationOverlapsTraining,
    divergedAtEpoch,
    stoppedAtEpoch,
    backend: 'cpu',
    ...(models.length > 1
      ? {
          companions: models.slice(1).map((mdl) => ({
            weights: mdl.bestWeights,
            bestValEsr: mdl.bestValEsr,
            finalTrainEsr: mdl.finalTrainEsr,
          })),
        }
      : {}),
  }
}
