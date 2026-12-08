import { describe, expect, it } from 'vitest'

import {
  alphaForRadius,
  buildSyntheticRecord,
  progressForRadius,
  R_DISC,
  R_LOCK,
  R_PROGRAM,
  R_PROGRAM_MIN,
  radiusForProgress,
  stylusXY,
  TAU,
  thetaForRadius,
} from './vinylGeometry'

describe('vinylGeometry', () => {
  it('places the Baerwald tonearm stylus accurately at any target radius', () => {
    for (const r of [R_LOCK, R_PROGRAM_MIN, 0.1, R_PROGRAM, R_DISC]) {
      const alpha = alphaForRadius(r)
      const [x, y] = stylusXY(alpha)
      expect(Math.hypot(x, y)).toBeCloseTo(r, 6)
    }
  })

  it('maps normalized playback progress to programme radii and back', () => {
    expect(radiusForProgress(0)).toBeCloseTo(R_PROGRAM, 6)
    expect(radiusForProgress(1)).toBeCloseTo(R_PROGRAM_MIN, 6)
    expect(progressForRadius(R_PROGRAM)).toBeCloseTo(0, 6)
    expect(progressForRadius(R_PROGRAM_MIN)).toBeCloseTo(1, 6)
    expect(progressForRadius(radiusForProgress(0.42))).toBeCloseTo(0.42, 6)
    expect(progressForRadius(0.2)).toBe(0)
    expect(progressForRadius(0.02)).toBe(1)
  })

  it('synthesizes monotonically decreasing grooves and peak-modulated vis rows', () => {
    const peaks = new Float32Array(200)
    for (let i = 0; i < 100; i += 1) peaks[i] = 0.05
    for (let i = 100; i < 200; i += 1) peaks[i] = 0.95

    const { rec, vis } = buildSyntheticRecord('Back in Black', 'AC/DC', peaks, 180)
    expect(rec.rTab.length).toBeGreaterThan(100)
    for (let i = 1; i < rec.rTab.length; i += 1) {
      expect(rec.rTab[i]!).toBeLessThanOrEqual(rec.rTab[i - 1]!)
    }
    expect(rec.thetaEnd).toBeCloseTo(vis.rows * TAU, 6)
    expect(rec.tracks[0]).toEqual({ title: 'Back in Black', artist: 'AC/DC' })

    // Quiet early rows vs loud late rows in programme region
    const earlyRow = 10
    const lateRow = vis.rows - 10
    expect(vis.data[lateRow * vis.cols]!).toBeGreaterThan(vis.data[earlyRow * vis.cols]! * 3)

    // Inverse lookup thetaForRadius is monotonically non-decreasing as r shrinks
    const thetaOuter = thetaForRadius(rec.rTab, R_PROGRAM - 0.01)
    const thetaInner = thetaForRadius(rec.rTab, R_PROGRAM_MIN + 0.01)
    expect(thetaInner).toBeGreaterThan(thetaOuter)
  })

  it('handles empty peaks and zero duration gracefully', () => {
    const { rec, vis } = buildSyntheticRecord('Empty', undefined, undefined, 0)
    expect(rec.rTab.length).toBeGreaterThan(0)
    expect(vis.rows).toBeGreaterThanOrEqual(60)
    expect(rec.tracks[0]).toEqual({ title: 'Empty' })
  })
})
