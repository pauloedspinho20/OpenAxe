import { describe, expect, it } from 'vitest'
import {
  SWITCH_CX,
  SWITCH_LIGHT,
  buildHexNutFacets,
  buildHexNutPath,
  computeSwitchLighting,
  hexFacetFacing,
} from './geometry'

describe('HardwareSwitch geometry', () => {
  it('points SWITCH_LIGHT toward the top-left quadrant', () => {
    expect(SWITCH_LIGHT.x).toBeLessThan(0)
    expect(SWITCH_LIGHT.y).toBeLessThan(0)
    expect(Math.hypot(SWITCH_LIGHT.x, SWITCH_LIGHT.y)).toBeCloseTo(1, 5)
  })

  it('builds a closed rounded hex nut path', () => {
    const path = buildHexNutPath()
    expect(path.startsWith('M ')).toBe(true)
    expect(path.endsWith('Z')).toBe(true)
    expect(path.match(/Q /g)).toHaveLength(6)
  })

  it('produces six hex facets with both lit and shaded faces', () => {
    const facets = buildHexNutFacets()
    expect(facets).toHaveLength(6)
    const facings = facets.map(hexFacetFacing)
    expect(facings.some((f) => f > 0.5)).toBe(true)
    expect(facings.some((f) => f < -0.5)).toBe(true)
  })

  it('flips lever tip symmetrically across center for OFF (left) vs ON (right)', () => {
    const off = computeSwitchLighting(false)
    const on = computeSwitchLighting(true)

    expect(off.tilt).toBe(-1)
    expect(on.tilt).toBe(1)
    expect(off.tipX).toBeLessThan(SWITCH_CX)
    expect(on.tipX).toBeGreaterThan(SWITCH_CX)
    expect(SWITCH_CX - off.tipX).toBeCloseTo(on.tipX - SWITCH_CX, 5)
  })

  it('varies lighting exposure, specular intensity, and cast shadow by lever position', () => {
    const off = computeSwitchLighting(false)
    const on = computeSwitchLighting(true)

    // Pointing left faces toward the top-left light -> brighter tip highlight, lighter shadow
    expect(off.lightExposure).toBeGreaterThan(on.lightExposure)
    expect(off.tipSpecularOpacity).toBeGreaterThan(on.tipSpecularOpacity)
    // Pointing right leans away from light -> stronger cast shadow & grazing shaft streak
    expect(on.castShadowOpacity).toBeGreaterThan(off.castShadowOpacity)
    expect(on.shaftSpecularOpacity).toBeGreaterThan(off.shaftSpecularOpacity)
  })
})
