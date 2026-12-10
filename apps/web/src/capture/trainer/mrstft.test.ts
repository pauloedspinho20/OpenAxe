// @vitest-environment node
import { describe, expect, it } from 'vitest'

import { NAM_MRSTFT_RESOLUTIONS, mrstftLoss, type StftResolution } from './mrstft'

const SMALL: StftResolution[] = [
  { fftSize: 16, hop: 4, winLength: 12 },
  { fftSize: 32, hop: 8, winLength: 20 },
]

function signals(n: number) {
  const target = new Float32Array(n)
  const pred = new Float32Array(n)
  for (let t = 0; t < n; t++) {
    target[t] = 0.6 * Math.sin(t * 0.37) + 0.2 * Math.cos(t * 1.1)
    pred[t] = 0.5 * Math.sin(t * 0.37 + 0.2) + 0.1 * Math.sin(t * 2.3)
  }
  return { target, pred }
}

describe('mrstftLoss', () => {
  it('is zero for identical signals and positive otherwise', () => {
    const { target, pred } = signals(4096)
    expect(mrstftLoss(target, target, 0)).toBeCloseTo(0, 6)
    expect(mrstftLoss(pred, target, 0)).toBeGreaterThan(0.1)
    expect(NAM_MRSTFT_RESOLUTIONS).toHaveLength(3)
  })

  it('skips resolutions longer than the scored stretch', () => {
    const { target, pred } = signals(600)
    // Only the 512-point resolution fits 600 samples.
    expect(mrstftLoss(pred, target, 0)).toBeGreaterThan(0)
    expect(mrstftLoss(pred, target, 200)).toBe(0)
  })

  it('matches finite-difference gradients', () => {
    const n = 80
    const start = 6
    const { target, pred } = signals(n)
    const grad = new Float32Array(n)
    mrstftLoss(pred, target, start, grad, 1, SMALL)
    // The samples before `start` are not scored.
    for (let t = 0; t < start; t++) expect(grad[t]).toBe(0)

    // Small: the log-magnitude term curves sharply around quiet bins.
    const eps = 2e-5
    const bad: string[] = []
    for (let t = start; t < n; t++) {
      const orig = pred[t]!
      pred[t] = orig + eps
      const up = mrstftLoss(pred, target, start, undefined, 1, SMALL)
      pred[t] = orig - eps
      const down = mrstftLoss(pred, target, start, undefined, 1, SMALL)
      pred[t] = orig
      const num = (up - down) / (2 * eps)
      const err = Math.abs(num - grad[t]!)
      if (!(err < 1e-4 || err / (Math.abs(num) + Math.abs(grad[t]!)) < 1e-2)) {
        bad.push(`${t}: ${num} vs ${grad[t]}`)
      }
    }
    expect(bad).toEqual([])
  })
})
