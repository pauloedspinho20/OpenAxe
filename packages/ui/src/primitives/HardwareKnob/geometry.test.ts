import { describe, expect, it } from 'vitest'
import { buildScallopedSkirtFacets, facetFacing, KNOB_LIGHT } from './geometry'

describe('scalloped skirt lighting', () => {
  const facets = buildScallopedSkirtFacets()

  it('splits each of the 7 lobes into valley, flank, crest and flank', () => {
    expect(facets).toHaveLength(28)
    for (const f of facets) expect(Math.hypot(f.nx, f.ny)).toBeCloseTo(1)
  })

  it('lights from the top-left, with one crest within half a lobe of it', () => {
    expect(KNOB_LIGHT.x).toBeLessThan(0)
    expect(KNOB_LIGHT.y).toBeLessThan(0)
    const crests = facets.filter((_, i) => i % 4 === 2)
    const best = Math.max(...crests.map((f) => facetFacing(f, 0)))
    expect(best).toBeGreaterThan(Math.cos((Math.PI * 2) / 7 / 2))
  })

  it('moves the light round the skirt as the knob turns', () => {
    const crest = facets[2]!
    const facings = [-135, -45, 45, 135].map((a) => facetFacing(crest, a))
    expect(new Set(facings.map((v) => v.toFixed(3))).size).toBe(4)
    // Turning by 360deg brings the same face back to the same light.
    expect(facetFacing(crest, 400)).toBeCloseTo(facetFacing(crest, 40))
  })
})
