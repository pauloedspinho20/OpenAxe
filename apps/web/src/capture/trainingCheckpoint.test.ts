// @vitest-environment node
import { describe, expect, it } from 'vitest'

import { audioFingerprint, decodeCheckpoint, encodeCheckpoint } from './trainingCheckpoint'

describe('training checkpoint', () => {
  it('round-trips weights, Adam state, history and settings', async () => {
    const f = (n: number, k: number) => Float32Array.from({ length: n }, (_, i) => i * k + 0.25)
    const saved = {
      info: {
        fingerprint: 'abc',
        preset: 'a2' as const,
        learningRate: 0.004,
        spectralLoss: true,
        totalEpochs: 100,
        history: [{ epoch: 1, trainEsr: 0.9, valEsr: 0.8, companionValEsr: [0.85] }],
        savedAt: 123,
      },
      checkpoint: {
        epoch: 7,
        step: 91,
        models: [
          { weights: f(5, 1), m: f(5, 2), v: f(5, 3), bestWeights: f(5, 4), bestValEsr: 0.5 },
          { weights: f(3, 5), m: f(3, 6), v: f(3, 7), bestWeights: f(3, 8), bestValEsr: Infinity },
        ],
      },
    }
    const back = await decodeCheckpoint(encodeCheckpoint(saved))
    expect(back.info).toEqual(saved.info)
    expect(back.checkpoint.epoch).toBe(7)
    expect(back.checkpoint.step).toBe(91)
    expect(back.checkpoint.models[0]!.v).toEqual(f(5, 3))
    expect(back.checkpoint.models[1]!.bestWeights).toEqual(f(3, 8))
    expect(back.checkpoint.models[1]!.bestValEsr).toBe(Infinity)
  })

  it('fingerprints the audio, not just its length', () => {
    const a = Float32Array.from({ length: 1000 }, (_, i) => Math.sin(i))
    const b = new Float32Array(a)
    expect(audioFingerprint(a, b)).toBe(audioFingerprint(a, new Float32Array(b)))
    b[0] = 2
    expect(audioFingerprint(a, b)).not.toBe(audioFingerprint(a, a))
  })
})
