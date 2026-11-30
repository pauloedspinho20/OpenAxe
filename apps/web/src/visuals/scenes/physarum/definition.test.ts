import { describe, expect, it } from 'vitest'

import { AGENT_COUNTS, SIM_RESOLUTIONS, TRAIL_RESOLUTIONS, physarum } from './definition'

describe('physarum definition', () => {
  it('rebuilds for exactly the buffer and render-target sizes', () => {
    const rebuild = physarum.params.filter((p) => p.rebuild).map((p) => p.key)
    expect(rebuild.sort()).toEqual(['agentCount', 'simResolution', 'trailResolution'])
  })

  it('defaults the sized selects to listed options', () => {
    const sel = (key: string) => {
      const p = physarum.params.find((x) => x.key === key)
      return p?.type === 'select' ? { def: p.default, values: p.options.map((o) => o.value) } : null
    }
    for (const [key, list] of [
      ['agentCount', AGENT_COUNTS],
      ['trailResolution', TRAIL_RESOLUTIONS],
      ['simResolution', SIM_RESOLUTIONS],
    ] as const) {
      const s = sel(key)
      expect(s?.values).toEqual(list.map(String))
      expect(s?.values).toContain(s?.def)
    }
  })
})
