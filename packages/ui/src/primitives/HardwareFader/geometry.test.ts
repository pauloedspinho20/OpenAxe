import { describe, expect, it } from 'vitest'
import {
  FADER_LIGHT,
  buildCapFacets,
  capFacetFacing,
  computeFaderLighting,
  normalizeValue,
} from './geometry'

describe('HardwareFader geometry', () => {
  it('points FADER_LIGHT toward the top-left quadrant', () => {
    expect(FADER_LIGHT.x).toBeLessThan(0)
    expect(FADER_LIGHT.y).toBeLessThan(0)
    expect(Math.hypot(FADER_LIGHT.x, FADER_LIGHT.y)).toBeCloseTo(1, 5)
  })

  it('normalizes values safely and clamps out-of-range inputs', () => {
    expect(normalizeValue(0.75, 0, 1.5)).toBeCloseTo(0.5, 5)
    expect(normalizeValue(-5, 0, 10)).toBe(0)
    expect(normalizeValue(20, 0, 10)).toBe(1)
    expect(normalizeValue(5, 10, 10)).toBe(0)
  })

  it('builds four beveled cap facets with top/left lit and bottom/right shaded', () => {
    const facets = buildCapFacets()
    expect(facets).toHaveLength(4)
    const [top, right, bottom, left] = facets.map(capFacetFacing)
    expect(top).toBeGreaterThan(0)
    expect(left).toBeGreaterThan(0)
    expect(bottom).toBeLessThan(0)
    expect(right).toBeLessThan(0)
  })

  it('varies exposure, specular shift, and shadow along vertical travel', () => {
    const bottom = computeFaderLighting(0, 'vertical')
    const top = computeFaderLighting(1, 'vertical')

    // Top of vertical track is closer to the top-left light source
    expect(top.lightExposure).toBeGreaterThan(bottom.lightExposure)
    expect(top.glintIntensity).toBeGreaterThan(bottom.glintIntensity)
    expect(top.specularShift).not.toBeCloseTo(bottom.specularShift, 2)
    // Shadow projects further down-right when cap is lower (away from light)
    expect(bottom.shadowDy).toBeGreaterThan(top.shadowDy)
    expect(bottom.shadowOpacity).toBeGreaterThan(top.shadowOpacity)
  })

  it('varies exposure and shadow along horizontal travel', () => {
    const left = computeFaderLighting(0, 'horizontal')
    const right = computeFaderLighting(1, 'horizontal')

    // Left end of horizontal track is closer to top-left light
    expect(left.lightExposure).toBeGreaterThan(right.lightExposure)
    expect(right.shadowDx).toBeGreaterThan(left.shadowDx)
  })
})
