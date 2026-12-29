import { describe, expect, it } from 'vitest'

import { RAMP_SIZE, absorption, mixRamp, randomInks } from './pigments'

const YELLOW = '#ffd400'
const BLUE = '#0a24e6'

const texel = (ramp: Float32Array, i: number, row = 0) =>
  Array.from(ramp.slice((row * RAMP_SIZE + i) * 4, (row * RAMP_SIZE + i) * 4 + 3))

describe('ink collision pigments', () => {
  it('mixes yellow and blue into green', () => {
    const [r, g, b] = texel(mixRamp(YELLOW, BLUE), RAMP_SIZE / 2) as [number, number, number]
    expect(g).toBeGreaterThan(r)
    expect(g).toBeGreaterThan(b)
  })

  it('runs from the first ink to the second, in range and lighter when diluted', () => {
    const ramp = mixRamp(YELLOW, BLUE)
    expect(texel(ramp, 0)[0]).toBeCloseTo(1, 1)
    expect(texel(ramp, RAMP_SIZE - 1)[2]).toBeCloseTo(0.79, 1)
    for (const v of ramp) {
      expect(v).toBeGreaterThanOrEqual(0)
      expect(v).toBeLessThanOrEqual(1)
    }
    const sum = (c: number[]) => c.reduce((a, v) => a + v, 0)
    expect(sum(texel(ramp, 40, 1))).toBeGreaterThan(sum(texel(ramp, 40)))
  })

  it('takes the ink colour out of light least', () => {
    const [r, , b] = absorption(YELLOW)
    expect(r).toBeLessThan(b)
  })

  it('picks two different valid inks from anywhere on the wheel', () => {
    for (let i = 0; i < 50; i++) {
      const [a, b] = randomInks(() => i / 50)
      expect(a).toMatch(/^#[0-9a-f]{6}$/)
      expect(b).toMatch(/^#[0-9a-f]{6}$/)
      expect(a).not.toBe(b)
    }
  })
})
