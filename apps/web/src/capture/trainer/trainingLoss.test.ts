// @vitest-environment node
import { describe, expect, it } from 'vitest'

import {
  computeEsrAndDcLoss,
  computeLossDenominator,
  epochWindowStarts,
  forwardAndBackwardCpu,
  forwardWaveNetCpu,
  initWaveNetWeights,
  planTrainingWindows,
} from './cpuTrainer'
import {
  WAVENET_PRESETS,
  computeReceptiveField,
  computeWaveNetWeightLayout,
  type WaveNetConfig,
} from './wavenetConfig'

const TINY: WaveNetConfig = {
  layers: [
    {
      input_size: 1,
      condition_size: 1,
      head_size: 2,
      channels: 3,
      kernel_size: 3,
      dilations: [1, 2],
      activation: 'Tanh',
      gated: false,
      head_bias: false,
    },
    {
      input_size: 3,
      condition_size: 1,
      head_size: 1,
      channels: 2,
      kernel_size: 3,
      dilations: [1, 4],
      activation: 'Tanh',
      gated: false,
      head_bias: true,
    },
  ],
  head: null,
  head_scale: 0.05,
}

function makeRng(seed: number) {
  let s = seed >>> 0
  return () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0
    return s / 4294967296
  }
}

describe('planTrainingWindows', () => {
  it('scores only outputs with a complete receptive field', () => {
    const config = WAVENET_PRESETS.standard.config
    const rf = computeReceptiveField(config)
    const plan = planTrainingWindows(config, 48000 * 10, 4096)
    expect(plan.warmup).toBe(rf - 1)
    expect(plan.evalStart).toBe(rf - 1)
    expect(plan.windowTotal).toBe(plan.warmup + plan.effectiveChunk)
    expect(plan.effectiveChunk).toBe(4096)
  })

  it('shrinks the scored chunk on short audio but never the warmup', () => {
    const config = WAVENET_PRESETS.standard.config
    const warmup = computeReceptiveField(config) - 1
    const plan = planTrainingWindows(config, warmup + 1000, 4096)
    expect(plan.evalStart).toBe(warmup)
    expect(plan.effectiveChunk).toBe(1000)
  })

  it('refuses audio shorter than the receptive field plus one chunk', () => {
    const config = WAVENET_PRESETS.standard.config
    const warmup = computeReceptiveField(config) - 1
    expect(() => planTrainingWindows(config, warmup + 100, 4096)).toThrow(/too short/)
  })
})

describe('epochWindowStarts', () => {
  it('keeps every window inside the data and varies the grid offset', () => {
    const rand = makeRng(7)
    const offsets = new Set<number>()
    for (let e = 0; e < 8; e++) {
      const starts = epochWindowStarts(50_000, 5_000, 1_000, rand)
      for (const s of starts) {
        expect(s).toBeGreaterThanOrEqual(0)
        expect(s + 5_000).toBeLessThanOrEqual(50_000)
      }
      offsets.add(Math.min(...starts) % 1_000)
    }
    expect(offsets.size).toBeGreaterThan(1)
  })
})

describe('normalised training loss', () => {
  it('matches finite-difference gradients with a fixed denominator', () => {
    const weights = initWaveNetWeights(TINY, 99)
    const layout = computeWaveNetWeightLayout(TINY)
    const T = 96
    const input = new Float32Array(T)
    const target = new Float32Array(T)
    for (let t = 0; t < T; t++) {
      input[t] = 0.6 * Math.sin(t * 0.19) + 0.25 * Math.cos(t * 0.43)
      target[t] = 0.5 * Math.tanh(2.2 * input[t]!)
    }
    const startIdx = computeReceptiveField(TINY) - 1
    const dcWeight = 0.05
    const lossDenom = computeLossDenominator(target, T - startIdx)

    const { grads } = forwardAndBackwardCpu(
      TINY,
      weights,
      input,
      target,
      startIdx,
      dcWeight,
      lossDenom,
    )

    const eps = 1e-3
    for (let i = 0; i < weights.length; i++) {
      if (i === layout.headScaleOffset) continue
      const orig = weights[i]!
      weights[i] = orig + eps
      const lPlus = computeEsrAndDcLoss(
        target,
        forwardWaveNetCpu(TINY, weights, input),
        startIdx,
        dcWeight,
        lossDenom,
      ).totalLoss
      weights[i] = orig - eps
      const lMinus = computeEsrAndDcLoss(
        target,
        forwardWaveNetCpu(TINY, weights, input),
        startIdx,
        dcWeight,
        lossDenom,
      ).totalLoss
      weights[i] = orig
      const numGrad = (lPlus - lMinus) / (2 * eps)
      const absErr = Math.abs(numGrad - grads[i]!)
      const relErr = absErr / Math.max(1e-4, Math.abs(numGrad) + Math.abs(grads[i]!))
      expect(absErr < 5e-4 || relErr < 2e-2).toBe(true)
    }
  })

  it('keeps gradients of a near-silent window small relative to a loud one', () => {
    const weights = initWaveNetWeights(TINY, 5)
    const T = 128
    const startIdx = computeReceptiveField(TINY) - 1
    const input = new Float32Array(T)
    const loud = new Float32Array(T)
    const quiet = new Float32Array(T)
    for (let t = 0; t < T; t++) {
      input[t] = 0.5 * Math.sin(t * 0.21)
      loud[t] = 0.4 * Math.tanh(3 * input[t]!)
      quiet[t] = 1e-4 * Math.sin(t * 0.37)
    }
    const norm = (g: Float32Array) => Math.sqrt(g.reduce((a, v) => a + v * v, 0))
    // Denominator from the whole "capture" (loud material dominates its power).
    const lossDenom = computeLossDenominator(loud, T - startIdx)

    const perWindowQuiet = forwardAndBackwardCpu(TINY, weights, input, quiet, startIdx, 0)
    const perWindowLoud = forwardAndBackwardCpu(TINY, weights, input, loud, startIdx, 0)
    const fixedQuiet = forwardAndBackwardCpu(TINY, weights, input, quiet, startIdx, 0, lossDenom)
    const fixedLoud = forwardAndBackwardCpu(TINY, weights, input, loud, startIdx, 0, lossDenom)

    // Per-window ESR lets the silent window dominate by orders of magnitude...
    expect(norm(perWindowQuiet.grads) / norm(perWindowLoud.grads)).toBeGreaterThan(100)
    // ...a shared denominator keeps it on the same scale as real material.
    expect(norm(fixedQuiet.grads) / norm(fixedLoud.grads)).toBeLessThan(10)
    // The reported per-window ESR is unchanged by the denominator choice.
    expect(fixedQuiet.esr).toBeCloseTo(perWindowQuiet.esr, 6)
  })
})
