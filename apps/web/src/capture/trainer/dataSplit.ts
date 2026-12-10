/**
 * Train / validation split for capture training.
 *
 * Validation is a held-out stretch at the end of the capture's *active*
 * material. Silence and sparse clicks at either end (the reference sweep's
 * lead/tail silence and calibration bursts, or a DAW's padding) are trimmed
 * first: scored as validation they made the ESR swing wildly from epoch to
 * epoch while telling nothing about the tone.
 */

/** Analysis block: 10 ms at 48 kHz (the capture pipeline always runs at 48 kHz). */
const BLOCK = 480
/** A block is active when its RMS is within this many dB of the loudest block. */
const ACTIVE_FLOOR_DB = -45
/** Material starts/ends at the first/last run of this many consecutive active blocks (300 ms). */
const MIN_ACTIVE_RUN_BLOCKS = 30

/** Validation length as a fraction of the active material, and its bounds in samples. */
const VAL_FRACTION = 0.15
const MIN_VAL_SCORED = 8192
const MAX_VAL_SCORED = 48000 * 6
/** Training needs at least this many samples after the warmup. */
const MIN_TRAIN_SCORED = 512

export interface ActiveRange {
  start: number
  end: number
}

/**
 * The span between the first and last 300 ms runs of continuous signal in
 * `samples`. Isolated clicks (calibration bursts are 8 ms wide, 150 ms apart)
 * never form such a run, so they are trimmed with the silence around them.
 * Returns the whole buffer when no such run exists.
 */
export function findActiveRange(samples: Float32Array): ActiveRange {
  const n = samples.length
  const blocks = Math.floor(n / BLOCK)
  if (blocks < MIN_ACTIVE_RUN_BLOCKS) return { start: 0, end: n }

  const rms = new Float64Array(blocks)
  let peak = 0
  for (let b = 0; b < blocks; b++) {
    let sq = 0
    const base = b * BLOCK
    for (let i = 0; i < BLOCK; i++) sq += samples[base + i]! * samples[base + i]!
    rms[b] = Math.sqrt(sq / BLOCK)
    if (rms[b]! > peak) peak = rms[b]!
  }
  const threshold = Math.max(1e-5, peak * Math.pow(10, ACTIVE_FLOOR_DB / 20))

  let firstRunStart = -1
  let lastRunEnd = -1
  let runStart = 0
  for (let b = 0; b <= blocks; b++) {
    const active = b < blocks && rms[b]! > threshold
    if (active) continue
    if (b - runStart >= MIN_ACTIVE_RUN_BLOCKS) {
      if (firstRunStart < 0) firstRunStart = runStart
      lastRunEnd = b
    }
    runStart = b + 1
  }
  if (firstRunStart < 0) return { start: 0, end: n }
  return { start: firstRunStart * BLOCK, end: Math.min(n, lastRunEnd * BLOCK) }
}

export interface TrainValSplit {
  trainIn: Float32Array
  trainOut: Float32Array
  /**
   * Validation input/target. The first `warmup` samples are history only
   * (taken from just before the held-out stretch); score from `warmup` on.
   */
  valIn: Float32Array
  valOut: Float32Array
  /** True when the capture was too short to hold anything out: validation re-uses training audio. */
  validationOverlapsTraining: boolean
  /**
   * The same split as sample indices into the input, for trainers that take
   * ranges (the NAM CLI): train is [0, trainStop); validation input is
   * [valStart, valStop), scored from valStart + warmup, exactly as NAM's
   * Dataset scores from start + receptive_field - 1.
   */
  ranges: { trainStop: number; valStart: number; valStop: number }
}

/**
 * Splits an aligned capture pair for a model whose receptive field is `rf`.
 * Training gets the active material before the validation stretch (it may
 * include the lead-in, where silence costs nothing under the shared loss
 * denominator); the trimmed tail is used by neither.
 */
export function splitTrainVal(
  input: Float32Array,
  target: Float32Array,
  rf: number,
): TrainValSplit {
  const N = Math.min(input.length, target.length)
  const warmup = Math.max(0, rf - 1)
  const { start, end } = findActiveRange(input.subarray(0, N))
  const activeLen = end - start

  // 15% of the material, at least MIN_VAL_SCORED but never more than a quarter of it.
  const valScored = Math.min(
    MAX_VAL_SCORED,
    Math.max(
      Math.floor(activeLen * VAL_FRACTION),
      Math.min(MIN_VAL_SCORED, Math.floor(activeLen * 0.25)),
    ),
  )
  const valStart = end - valScored
  const trainLen = valStart
  // Training windows need warmup + a chunk, and the held-out stretch must be
  // inside the active material.
  if (valStart >= start && trainLen >= warmup + MIN_TRAIN_SCORED) {
    return {
      trainIn: input.subarray(0, trainLen),
      trainOut: target.subarray(0, trainLen),
      valIn: input.subarray(valStart - warmup, end),
      valOut: target.subarray(valStart - warmup, end),
      validationOverlapsTraining: false,
      ranges: { trainStop: trainLen, valStart: valStart - warmup, valStop: end },
    }
  }

  // Too short to hold anything out: validate on the active material itself
  // (prefixed by history where available) and say so.
  const histStart = Math.max(0, start - warmup)
  const pad = warmup - (start - histStart)
  const valIn = new Float32Array(pad + (end - histStart))
  const valOut = new Float32Array(pad + (end - histStart))
  valIn.set(input.subarray(histStart, end), pad)
  valOut.set(target.subarray(histStart, end), pad)
  return {
    trainIn: input.subarray(0, N),
    trainOut: target.subarray(0, N),
    valIn,
    valOut,
    validationOverlapsTraining: true,
    ranges: { trainStop: N, valStart: histStart, valStop: end },
  }
}
