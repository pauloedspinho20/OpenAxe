import { describe, expect, it } from 'vitest'
import { createMeterBallistics } from './meterBallistics'

describe('createMeterBallistics', () => {
  it('rises at once and falls smoothly after a click', () => {
    const next = createMeterBallistics()
    next(0, 0)
    expect(next(0.8, 16).level).toBe(0.8)
    let previous = 0.8
    for (let now = 32; now <= 500; now += 16) {
      const { level } = next(0, now)
      expect(level).toBeLessThan(previous)
      expect(previous - level).toBeLessThan(0.05)
      previous = level
    }
    // Still showing when the next click comes, at 120 BPM.
    expect(previous).toBeGreaterThan(0.15)
  })

  it('falls at the same speed whatever the frame rate', () => {
    const after = (step: number) => {
      const next = createMeterBallistics()
      next(1, 0)
      let level = 1
      for (let now = step; now <= 400; now += step) level = next(0, now).level
      return level
    }
    expect(after(8)).toBeCloseTo(after(40), 5)
  })

  it('follows a louder signal while falling, and comes to rest at zero', () => {
    const next = createMeterBallistics()
    next(1, 0)
    expect(next(0.95, 500).level).toBe(0.95)
    expect(next(0, 5000).level).toBe(0)
  })

  it('holds the loudest peak of the last second', () => {
    const next = createMeterBallistics()
    next(0.8, 0)
    expect(next(0.1, 900).held).toBe(0.8)
    expect(next(0.1, 1100).held).toBe(0.1)
  })
})
