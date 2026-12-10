import { splitTrainVal } from './dataSplit'
import type { NamLoudnessMetadata } from './namLoudness'
import {
  computeReceptiveField,
  computeWaveNetWeightLayout,
  type WaveNetConfig,
} from './wavenetConfig'

export interface TrainProgress {
  epoch: number
  totalEpochs: number
  trainEsr: number
  valEsr: number
  bestValEsr: number
  elapsedMs: number
  backend: 'webgpu' | 'cpu'
}

export interface TrainOptions {
  config: WaveNetConfig
  input: Float32Array
  target: Float32Array
  epochs: number
  learningRate?: number
  dcLossWeight?: number
  chunkSize?: number
  batchChunksPerStep?: number
  signal?: AbortSignal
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
  /**
   * NAM-style `loudness`/`gain` metadata of the returned weights (see
   * namLoudness.ts); set by the training job when it was given NAM's
   * standard input, else absent.
   */
  namLoudness?: NamLoudnessMetadata | null
  backend: 'webgpu' | 'cpu'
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
      fillXavier(layerLayout.convWeight, layerLayout.convWeightLen, arr.channels * arr.kernel_size)
      // convBias initialized to 0
      fillXavier(layerLayout.inputMixinWeight, layerLayout.inputMixinWeightLen, arr.condition_size)
      fillXavier(layerLayout.layer1x1Weight, layerLayout.layer1x1WeightLen, arr.channels)
      // layer1x1Bias initialized to 0
    }

    fillXavier(arrLayout.headRechannelWeight, arrLayout.headRechannelWeightLen, arr.channels)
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
    const K = arr.kernel_size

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
          const aVal = Math.tanh(z)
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
    forwardConv1x1(
      headAcc,
      C,
      arr.head_size,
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
    const K = arr.kernel_size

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
          const aVal = Math.tanh(z)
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
    forwardConv1x1(
      headAcc,
      C,
      arr.head_size,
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
  const loss = errSq / denom + dcWeight * dcLoss

  let dHeadOut = new Float32Array(T)
  const invDenom2 = 2.0 / denom
  const dcScale2 = dcWeight * (2.0 / n) * meanErr
  for (let t = s; t < T; t++) {
    const diff = pred[t]! - target[t]!
    dHeadOut[t] = config.head_scale * (invDenom2 * diff + dcScale2)
  }

  let dLayerOut = new Float32Array(caches[caches.length - 1]!.layerOutput.length)

  // ── Backward across LayerArrays ────────────────────────────────────────
  for (let a = config.layers.length - 1; a >= 0; a--) {
    const arr = config.layers[a]!
    const arrLayout = layout.arrays[a]!
    const cache = caches[a]!
    const C = arr.channels
    const K = arr.kernel_size

    // Backprop _head_rechannel
    const dHeadAcc = new Float32Array(C * T)
    for (let o = 0; o < arr.head_size; o++) {
      const dRow = o * T
      if (arr.head_bias) {
        let bGrad = 0
        for (let t = 0; t < T; t++) bGrad += dHeadOut[dRow + t]!
        grads[arrLayout.headRechannelBias + o]! += bGrad
      }
      for (let i = 0; i < C; i++) {
        const wIdx = arrLayout.headRechannelWeight + o * C + i
        const w = flatWeights[wIdx]!
        const inRow = i * T
        let wGrad = 0
        for (let t = 0; t < T; t++) {
          const dy = dHeadOut[dRow + t]!
          wGrad += dy * cache.headAcc[inRow + t]!
          dHeadAcc[inRow + t]! += w * dy
        }
        grads[wIdx]! += wGrad
      }
    }

    let dX = dLayerOut

    for (let l = arr.dilations.length - 1; l >= 0; l--) {
      const d = arr.dilations[l]!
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

      // Activation derivative: dZ = dAct * (1 - act^2)
      const dZ = new Float32Array(C * T)
      for (let idx = 0; idx < C * T; idx++) {
        const aVal = act[idx]!
        dZ[idx] = dAct[idx]! * (1 - aVal * aVal)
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

export async function trainWaveNetCpu(options: TrainOptions): Promise<TrainResult> {
  const {
    config,
    input,
    target,
    epochs,
    learningRate = 0.004,
    dcLossWeight = 0.001,
    chunkSize = 4096,
    batchChunksPerStep = DEFAULT_BATCH_CHUNKS,
    signal,
    onProgress,
  } = options

  const rf = computeReceptiveField(config)
  const { trainIn, trainOut, valIn, valOut, validationOverlapsTraining } = splitTrainVal(
    input,
    target,
    rf,
  )
  const trainLen = trainIn.length
  const { warmup, effectiveChunk, windowTotal, evalStart } = planTrainingWindows(
    config,
    trainLen,
    chunkSize,
  )
  assertFiniteAudio(input, target)
  const lossDenom = computeLossDenominator(trainOut, windowTotal - evalStart)
  const batchSize = Math.max(1, Math.floor(batchChunksPerStep))
  let divergedAtEpoch: number | null = null

  const weights = initWaveNetWeights(config, 42)
  const bestWeights = new Float32Array(weights)
  const layout = computeWaveNetWeightLayout(config)
  const m = new Float32Array(weights.length)
  const v = new Float32Array(weights.length)
  const batchGrads = new Float32Array(weights.length)

  const rand = createMulberry32(1337)
  const beta1 = 0.9
  const beta2 = 0.999
  const eps = 1e-8
  let step = 0
  let bestValEsr = Infinity
  let finalTrainEsr = 1.0
  const t0 = performance.now()

  for (let epoch = 1; epoch <= epochs; epoch++) {
    if (signal?.aborted) {
      throw new DOMException('Training cancelled', 'AbortError')
    }

    const order = epochWindowStarts(trainLen, windowTotal, effectiveChunk, rand)
    const lr = learningRate * Math.pow(0.993, epoch - 1)
    let epochErrSq = 0
    let epochTargetSq = 0

    for (let b = 0; b < order.length; b += batchSize) {
      if (signal?.aborted) {
        throw new DOMException('Training cancelled', 'AbortError')
      }
      const batch = order.slice(b, b + batchSize)
      batchGrads.fill(0)
      for (const start of batch) {
        const chunkIn = trainIn.subarray(start, start + windowTotal)
        const chunkOut = trainOut.subarray(start, start + windowTotal)
        const { errSq, targetSq, grads } = forwardAndBackwardCpu(
          config,
          weights,
          chunkIn,
          chunkOut,
          evalStart,
          dcLossWeight,
          lossDenom,
        )
        epochErrSq += errSq
        epochTargetSq += targetSq
        for (let i = 0; i < grads.length; i++) batchGrads[i]! += grads[i]!
      }

      // Mean over the batch, then global gradient norm clip to 1.0 (head_scale frozen)
      const invBatch = 1 / batch.length
      batchGrads[layout.headScaleOffset] = 0
      let normSq = 0
      for (let i = 0; i < batchGrads.length; i++) {
        batchGrads[i]! *= invBatch
        normSq += batchGrads[i]! * batchGrads[i]!
      }
      const norm = Math.sqrt(normSq)
      const clipScale = norm > 1.0 ? 1.0 / norm : 1.0

      step += 1
      const b1Corr = 1 - Math.pow(beta1, step)
      const b2Corr = 1 - Math.pow(beta2, step)

      for (let i = 0; i < weights.length; i++) {
        if (i === layout.headScaleOffset) continue
        const g = batchGrads[i]! * clipScale
        const mNew = beta1 * m[i]! + (1 - beta1) * g
        const vNew = beta2 * v[i]! + (1 - beta2) * g * g
        m[i] = mNew
        v[i] = vNew
        const mHat = mNew / b1Corr
        const vHat = vNew / b2Corr
        weights[i]! -= (lr * mHat) / (Math.sqrt(vHat) + eps)
      }

      await new Promise((r) => setTimeout(r, 0))
    }

    finalTrainEsr = epochErrSq / (epochTargetSq + 1e-5)

    const valPred = forwardWaveNetCpu(config, weights, valIn)
    const valMetrics = computeEsrAndDcLoss(valOut, valPred, warmup, dcLossWeight)
    const valEsr = valMetrics.esr
    if (checkEpochFinite(epoch, finalTrainEsr, valEsr, bestValEsr) === 'stop') {
      divergedAtEpoch = epoch
      break
    }

    if (valEsr < bestValEsr) {
      bestValEsr = valEsr
      bestWeights.set(weights)
    }

    onProgress?.({
      epoch,
      totalEpochs: epochs,
      trainEsr: finalTrainEsr,
      valEsr,
      bestValEsr,
      elapsedMs: performance.now() - t0,
      backend: 'cpu',
    })

    await new Promise((r) => setTimeout(r, 0))
  }

  const bestValPred = forwardWaveNetCpu(config, bestWeights, valIn)
  return {
    weights: bestWeights,
    bestValEsr,
    finalTrainEsr,
    validationInput: valIn.slice(warmup),
    validationTarget: valOut.slice(warmup),
    validationPred: bestValPred.slice(warmup),
    validationOverlapsTraining,
    divergedAtEpoch,
    backend: 'cpu',
  }
}
