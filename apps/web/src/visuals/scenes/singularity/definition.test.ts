import { describe, expect, it } from 'vitest'

import { singularity } from './definition'
import { DEEP_NOISE_MEAN, DEEP_NOISE_STD, createDeepNoiseData } from './noise'

function channelStats(rgba: Uint8Array, channel: number, count: number) {
  let sum = 0
  for (let i = 0; i < count; i++) sum += rgba[i * 4 + channel]! / 255
  const mean = sum / count

  let sq = 0
  for (let i = 0; i < count; i++) {
    const d = rgba[i * 4 + channel]! / 255 - mean
    sq += d * d
  }
  return { mean, std: Math.sqrt(sq / count) }
}

function correlation(rgba: Uint8Array, chA: number, chB: number, count: number) {
  const a = channelStats(rgba, chA, count)
  const b = channelStats(rgba, chB, count)
  let cov = 0
  for (let i = 0; i < count; i++) {
    cov += (rgba[i * 4 + chA]! / 255 - a.mean) * (rgba[i * 4 + chB]! / 255 - b.mean)
  }
  return cov / (count * a.std * b.std)
}

describe('singularity definition', () => {
  it('rebuilds only for the raymarch iteration count', () => {
    const rebuild = singularity.params.filter((p) => p.rebuild).map((p) => p.key)
    expect(rebuild).toEqual(['iterations'])
  })

  it('generates a seamless, uncorrelated deep-noise buffer with matched stats', () => {
    const size = 128
    const count = size * size
    const rgba = createDeepNoiseData(size)
    expect(rgba).toHaveLength(count * 4)

    for (let i = 0; i < count; i++) {
      expect(rgba[i * 4 + 3]).toBe(255)
    }

    for (let ch = 0; ch < 3; ch++) {
      const { mean, std } = channelStats(rgba, ch, count)
      expect(Math.abs(mean - DEEP_NOISE_MEAN)).toBeLessThan(0.015)
      expect(Math.abs(std - DEEP_NOISE_STD)).toBeLessThan(0.01)
    }

    expect(Math.abs(correlation(rgba, 0, 1, count))).toBeLessThan(0.2)
    expect(Math.abs(correlation(rgba, 0, 2, count))).toBeLessThan(0.2)
    expect(Math.abs(correlation(rgba, 1, 2, count))).toBeLessThan(0.2)

    // Seamless wrapping: top/bottom and left/right edges should transition smoothly.
    let edgeDiffH = 0
    let edgeDiffV = 0
    for (let i = 0; i < size; i++) {
      for (let ch = 0; ch < 3; ch++) {
        edgeDiffH += Math.abs(rgba[i * 4 + ch]! - rgba[((size - 1) * size + i) * 4 + ch]!) / 255
        edgeDiffV +=
          Math.abs(rgba[i * size * 4 + ch]! - rgba[(i * size + size - 1) * 4 + ch]!) / 255
      }
    }
    expect(edgeDiffH / (size * 3)).toBeLessThan(0.025)
    expect(edgeDiffV / (size * 3)).toBeLessThan(0.025)
  })
})
