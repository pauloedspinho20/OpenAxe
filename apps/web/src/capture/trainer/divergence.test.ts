// @vitest-environment node
import { describe, expect, it } from 'vitest'

import {
  TrainingDivergedError,
  assertFiniteAudio,
  checkEpochFinite,
  trainWaveNetCpu,
} from './cpuTrainer'
import { WAVENET_PRESETS } from './wavenetConfig'

describe('checkEpochFinite', () => {
  it('continues while losses are finite', () => {
    expect(checkEpochFinite(3, 0.1, 0.2, 0.2)).toBe('ok')
  })
  it('stops and keeps the best epoch once a loss goes non-finite', () => {
    expect(checkEpochFinite(5, NaN, 0.2, 0.15)).toBe('stop')
    expect(checkEpochFinite(5, 0.1, Infinity, 0.15)).toBe('stop')
  })
  it('throws when no epoch was ever usable', () => {
    expect(() => checkEpochFinite(1, NaN, NaN, Infinity)).toThrow(TrainingDivergedError)
  })
})

describe('assertFiniteAudio', () => {
  it('names the buffer and sample index', () => {
    const ok = new Float32Array(10)
    const bad = new Float32Array(10)
    bad[7] = NaN
    expect(() => assertFiniteAudio(ok, ok)).not.toThrow()
    expect(() => assertFiniteAudio(ok, bad)).toThrow(/output audio .* sample at 7/)
  })
})

describe('trainWaveNetCpu', () => {
  const n = 48000
  const input = new Float32Array(n)
  for (let i = 0; i < n; i++) input[i] = 0.5 * Math.sin((2 * Math.PI * 220 * i) / 48000)
  const target = input.map((x) => Math.tanh(3 * x))

  it('rejects NaN audio before training', async () => {
    const bad = new Float32Array(target)
    bad[100] = NaN
    await expect(
      trainWaveNetCpu({ config: WAVENET_PRESETS.nano.config, input, target: bad, epochs: 1 }),
    ).rejects.toThrow(/invalid \(NaN or infinite\)/)
  })

  it('stops at divergence instead of training on garbage', async () => {
    let epochsReported = 0
    const run = trainWaveNetCpu({
      config: WAVENET_PRESETS.nano.config,
      input,
      target,
      epochs: 30,
      learningRate: 1e30,
      onProgress: () => epochsReported++,
    })
    // Either an earlier epoch was usable (kept, stopped early) or none was.
    const outcome = await run.then(
      (r) => r,
      (e: unknown) => e,
    )
    if (outcome instanceof TrainingDivergedError) {
      expect(epochsReported).toBe(0)
    } else {
      const r = outcome as Awaited<typeof run>
      expect(r.divergedAtEpoch).not.toBeNull()
      expect(Number.isFinite(r.bestValEsr)).toBe(true)
      expect(r.weights.every(Number.isFinite)).toBe(true)
      expect(epochsReported).toBeLessThan(30)
    }
  })
})
