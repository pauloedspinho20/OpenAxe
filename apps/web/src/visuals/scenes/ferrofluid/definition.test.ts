import { describe, expect, it } from 'vitest'

import { HEIGHT_RESOLUTIONS, PARTICLE_COUNTS, PLANE_RESOLUTIONS, ferrofluid } from './definition'

describe('ferrofluid definition', () => {
  it('rebuilds for exactly the buffer and geometry sizes', () => {
    const rebuild = ferrofluid.params.filter((p) => p.rebuild).map((p) => p.key)
    expect(rebuild.sort()).toEqual(['heightResolution', 'particleCount', 'planeResolution'])
  })

  it('defaults the sized selects to listed options', () => {
    for (const [key, list] of [
      ['particleCount', PARTICLE_COUNTS],
      ['heightResolution', HEIGHT_RESOLUTIONS],
      ['planeResolution', PLANE_RESOLUTIONS],
    ] as const) {
      const p = ferrofluid.params.find((x) => x.key === key)
      expect(p?.type).toBe('select')
      if (p?.type !== 'select') continue
      expect(p.options.map((o) => o.value)).toEqual(list.map(String))
      expect(p.options.map((o) => o.value)).toContain(p.default)
    }
  })
})
