import { describe, expect, it } from 'vitest'
import { bandWeights, responseDb } from './bandMath'

describe('bandWeights', () => {
  it('always adds up to the whole signal', () => {
    for (const hz of [20, 200, 640, 2000, 20000]) {
      expect(bandWeights(hz, 200, 2000).reduce((a, b) => a + b)).toBeCloseTo(1, 10)
    }
  })

  it('shares a split evenly between its two bands', () => {
    const [low, mid] = bandWeights(200, 200, 8000)
    expect(low).toBeCloseTo(0.5, 5)
    expect(mid).toBeCloseTo(0.5, 3)
  })
})

describe('responseDb', () => {
  it('is each band’s own gain away from the splits', () => {
    const at = (hz: number) => responseDb(hz, 200, 2000, [-12, 6, 0], 1)
    expect(at(25)).toBeCloseTo(-12, 1)
    // The core measures 5.92 dB here (multiband_compressor_test.cpp).
    expect(at(630)).toBeCloseTo(5.9, 1)
    expect(at(18000)).toBeCloseTo(0, 1)
  })

  it('is flat when the mix is dry', () => {
    expect(responseDb(100, 200, 2000, [-24, 12, 12], 0)).toBeCloseTo(0, 10)
  })
})
