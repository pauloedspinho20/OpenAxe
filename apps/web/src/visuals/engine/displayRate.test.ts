import { describe, expect, it } from 'vitest'

import { DisplayRateTracker, snapRefreshRate } from './displayRate'

describe('snapRefreshRate', () => {
  it('snaps standard refresh rates cleanly', () => {
    expect(snapRefreshRate(60)).toBe(60)
    expect(snapRefreshRate(120)).toBe(120)
    expect(snapRefreshRate(144)).toBe(144)
    expect(snapRefreshRate(165)).toBe(165)
    expect(snapRefreshRate(240)).toBe(240)
    expect(snapRefreshRate(360)).toBe(360)
  })

  it('snaps NTSC and minor rAF jitter within 3%', () => {
    expect(snapRefreshRate(59.94)).toBe(60)
    expect(snapRefreshRate(61.1)).toBe(60)
    expect(snapRefreshRate(119.88)).toBe(120)
    expect(snapRefreshRate(143.9)).toBe(144)
    expect(snapRefreshRate(239.76)).toBe(240)
  })

  it('preserves non-standard rates outside the 3% tolerance', () => {
    expect(snapRefreshRate(85)).toBe(85)
    expect(snapRefreshRate(132)).toBe(132)
  })
})

describe('DisplayRateTracker', () => {
  function feed(tracker: DisplayRateTracker, startNow: number, deltas: number[]) {
    let now = startNow
    let last: number | null = tracker.sample(now)
    for (const dt of deltas) {
      now += dt
      last = tracker.sample(now)
    }
    return { now, last }
  }

  it('returns null until 12 valid deltas are collected', () => {
    const tracker = new DisplayRateTracker()
    const { last } = feed(tracker, 1000, Array(11).fill(1000 / 120))
    expect(last).toBeNull()
    expect(tracker.current).toBeNull()
    expect(tracker.sample(1000 + 12 * (1000 / 120))).toBe(120)
    expect(tracker.current).toBe(120)
  })

  it.each([60, 120, 144, 165, 240])('detects %i Hz accurately', (hz) => {
    const tracker = new DisplayRateTracker()
    const { last } = feed(tracker, 100, Array(20).fill(1000 / hz))
    expect(last).toBe(hz)
  })

  it('stays resilient when up to 50% of frames run slow on a 120 Hz display', () => {
    const tracker = new DisplayRateTracker()
    const deltas: number[] = []
    for (let i = 0; i < 24; i++) {
      deltas.push(i % 2 === 0 ? 1000 / 120 : 1000 / 60)
    }
    const { last } = feed(tracker, 500, deltas)
    expect(last).toBe(120)
  })

  it('ignores >100 ms background gaps and isolated <4 ms glitches', () => {
    const tracker = new DisplayRateTracker()
    const deltas = [
      ...Array(10).fill(1000 / 120),
      500, // background tab pause: ignored
      0.5, // sub-ms duplicate callback: ignored
      ...Array(5).fill(1000 / 120),
    ]
    const { last } = feed(tracker, 100, deltas)
    expect(last).toBe(120)
  })

  it('adapts when display refresh rate changes between 120 Hz and 60 Hz', () => {
    const tracker = new DisplayRateTracker()
    const first = feed(tracker, 0, Array(30).fill(1000 / 120))
    expect(first.last).toBe(120)
    const second = feed(tracker, first.now, Array(30).fill(1000 / 60))
    expect(second.last).toBe(60)
  })

  it('resetTiming drops stale pause gaps while preserving the measured rate', () => {
    const tracker = new DisplayRateTracker()
    const { now, last } = feed(tracker, 0, Array(15).fill(1000 / 144))
    expect(last).toBe(144)
    tracker.resetTiming()
    expect(tracker.current).toBe(144)
    // First sample after resume anchors prevNow without recording a stale gap.
    tracker.sample(now + 20)
    expect(tracker.sample(now + 20 + 1000 / 144)).toBe(144)
  })
})
