import { describe, expect, it } from 'vitest'
import { FACTORY_PACK } from './factoryPack'

describe('FACTORY_PACK manifest', () => {
  const { models } = FACTORY_PACK

  it('has unique tone ids', () => {
    const ids = models.map((m) => m.toneId)
    expect(new Set(ids).size).toBe(ids.length)
  })

  it('discloses creator, gear and license for every model', () => {
    for (const m of models) {
      expect(m.name.length, String(m.toneId)).toBeGreaterThan(0)
      expect(m.creator).toMatch(/^[a-z0-9._-]+$/)
      expect(m.license.length).toBeGreaterThan(0)
    }
  })

  it("never lists TONE3000's own account (endorsement risk)", () => {
    expect(models.map((m) => m.creator)).not.toContain('tone3000')
  })
})
