// @vitest-environment node
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

import { decodeWavFile } from '../wavCodec'
import { computeNamLoudnessMetadata } from './namLoudness'
import { initWaveNetWeights } from './cpuTrainer'
import { WAVENET_PRESETS } from './wavenetConfig'

const standardInput = decodeWavFile(
  new Uint8Array(readFileSync('public/nam-trainer/loudness_input.wav')).buffer,
).samples

// neural-amp-modeler 0.13.0 BaseNet._metadata_loudness() / _metadata_gain()
// for the model in 'matches neural-amp-modeler 0.13 on a fixed model'.
const NAM_LOUDNESS = -46.8598747253418
const NAM_GAIN = 0.020576736524275222

describe('computeNamLoudnessMetadata', () => {
  it('reads the vendored standard input (1 s at 48 kHz)', () => {
    expect(standardInput.length).toBe(48000)
  })

  it('matches neural-amp-modeler 0.13 on a fixed model', () => {
    // Reference values from NAM's own BaseNet._metadata_loudness/_metadata_gain
    // for this exact model (Feather, initWaveNetWeights seed 3), computed in
    // a neural-amp-modeler 0.13.0 venv.
    const config = WAVENET_PRESETS.feather.config
    const weights = initWaveNetWeights(config, 3)
    const { loudness, gain } = computeNamLoudnessMetadata(config, weights, standardInput)
    expect(loudness).toBeCloseTo(NAM_LOUDNESS, 3)
    expect(gain).toBeCloseTo(NAM_GAIN, 4)
    // Twelve CPU forward passes over 1 s of audio: ~4 s on a laptop, ~10-13 s
    // on a busy CI runner, past vitest's 10 s default.
  }, 60_000)
})
