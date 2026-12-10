/**
 * The `loudness` and `gain` metadata of a `.nam` file, computed the way NAM's
 * trainer does (neural-amp-modeler `BaseNet._metadata_loudness` /
 * `_metadata_gain`): run the model on NAM's standardized 1 s input
 * (public/nam-trainer/loudness_input.wav). Players use `loudness` to
 * normalize output level, so a capture from here should mean the same thing
 * as any other NAM model; the K-weighted loudness of the recording does not.
 */

import { forwardWaveNetCpu, type TrainResult } from './cpuTrainer'
import { computeReceptiveField, type WaveNetConfig } from './wavenetConfig'

export const NAM_LOUDNESS_INPUT_URL = '/nam-trainer/loudness_input.wav'

export interface NamLoudnessMetadata {
  /** dB RMS of the model's output for the standard input. */
  loudness: number
  /** 0..1: how much gain/compression the model seems to have. */
  gain: number
}

function rms(y: Float32Array): number {
  let s = 0
  for (let i = 0; i < y.length; i++) s += y[i]! * y[i]!
  return Math.sqrt(s / Math.max(1, y.length))
}

export function computeNamLoudnessMetadata(
  config: WaveNetConfig,
  weights: Float32Array,
  standardInput: Float32Array,
): NamLoudnessMetadata {
  // Like NAM's forward(pad_start=True): receptive_field - 1 zeros go in front
  // of the input and the whole network runs over them, so each layer starts
  // from its settled response to silence rather than from zero activations.
  const pad = computeReceptiveField(config) - 1
  const padded = new Float32Array(pad + standardInput.length)
  const at = (gain: number) => {
    for (let i = 0; i < standardInput.length; i++) padded[pad + i] = standardInput[i]! * gain
    return rms(forwardWaveNetCpu(config, weights, padded).subarray(pad))
  }
  const loudness = 20 * Math.log10(at(1))

  // NAM: output level at 11 input gains from 0 to 1, placed between a linear
  // response ("triangle", 0) and a fully compressed one ("square", 1).
  const levels = Array.from({ length: 11 }, (_, i) => at(i / 10))
  const maxGain = levels[10]! * levels.length
  const minGain = 0.5 * maxGain
  const sum = levels.reduce((a, b) => a + b, 0)
  const gain = Math.min(1, Math.max(0, (sum - minGain) / (maxGain - minGain)))
  return { loudness, gain }
}

/** Sets `namLoudness` on a training result and each of its companions. */
export function addNamLoudness(
  result: TrainResult,
  config: WaveNetConfig,
  companions: WaveNetConfig[],
  standardInput: Float32Array,
): void {
  result.namLoudness = computeNamLoudnessMetadata(config, result.weights, standardInput)
  result.companions?.forEach((c, i) => {
    const cfg = companions[i]
    if (cfg) c.namLoudness = computeNamLoudnessMetadata(cfg, c.weights, standardInput)
  })
}

let cachedInput: Promise<Float32Array | null> | null = null

/** Loads the standard input once; null if it can't be fetched or decoded. */
export function loadNamLoudnessInput(
  decode: (buf: ArrayBuffer) => Float32Array,
): Promise<Float32Array | null> {
  if (!cachedInput) {
    cachedInput = fetch(NAM_LOUDNESS_INPUT_URL)
      .then((r) => (r.ok ? r.arrayBuffer() : Promise.reject(new Error(`HTTP ${r.status}`))))
      .then(decode)
      .catch((e: unknown) => {
        console.warn('[namLoudness] standard input unavailable', e)
        cachedInput = null
        return null
      })
  }
  return cachedInput
}
