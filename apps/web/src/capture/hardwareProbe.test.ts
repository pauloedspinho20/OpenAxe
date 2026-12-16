import { describe, expect, it } from 'vitest'

import { evaluateLevelProbe, evaluateSafetyProbe, sendDbToGain } from './hardwareCapture'

describe('safety probe pass (-24 dBFS)', () => {
  it('stops on a hot return that suggests a feedback loop', () => {
    expect(evaluateSafetyProbe(0.75, 0)?.status).toBe('hot')
    expect(evaluateSafetyProbe(0.2, 3)?.status).toBe('hot')
  })

  it('stops on a silent return', () => {
    expect(evaluateSafetyProbe(0.0001, 0)?.status).toBe('silent')
  })

  it('lets a moderate return continue to the level pass', () => {
    // 0.1 at -24 dB would be ~1.6 at full send: only the level pass can tell.
    expect(evaluateSafetyProbe(0.1, 0)).toBeNull()
  })
})

describe('level probe pass (capture send level)', () => {
  it('flags clipping or peaks above -1 dBFS', () => {
    expect(evaluateLevelProbe(0.95, 0, 0).status).toBe('hot')
    expect(evaluateLevelProbe(0.5, 12, 0).status).toBe('hot')
  })

  it('accepts a return with headroom', () => {
    const v = evaluateLevelProbe(0.5, 0, -6)
    expect(v.status).toBe('safe')
    expect(v.message).toContain('-6 dB send')
  })

  it('suggests more gain for a very low return', () => {
    expect(evaluateLevelProbe(0.01, 0, 0).status).toBe('low')
  })
})

describe('sendDbToGain', () => {
  it('converts dB to linear gain', () => {
    expect(sendDbToGain(0)).toBe(1)
    expect(sendDbToGain(-6)).toBeCloseTo(0.501, 3)
  })
})
