import { describe, expect, it } from 'vitest'
import { FACTORY_PACK } from './factoryPack'
import { SLOTS_PER_SCENE } from '../scenes/types'

describe('FACTORY_PACK manifest', () => {
  const { models, presets, scenes } = FACTORY_PACK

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

  it('points every block at a NAM model and every irRef at an IR', () => {
    for (const p of presets) {
      for (const b of p.blocks) expect(models[b.modelRef]?.slot, p.id).toBe('model')
      if (p.irRef != null) expect(models[p.irRef]?.slot, p.id).toBe('ir')
    }
  })

  it('uses every model in at least one preset', () => {
    const used = new Set<number>()
    for (const p of presets) {
      p.blocks.forEach((b) => used.add(b.modelRef))
      if (p.irRef != null) used.add(p.irRef)
    }
    models.forEach((_, i) => expect(used.has(i), `model ${i}`).toBe(true))
  })

  it('has unique preset ids and bank slots', () => {
    expect(new Set(presets.map((p) => p.id)).size).toBe(presets.length)
    expect(new Set(presets.map((p) => p.bankSlot)).size).toBe(presets.length)
  })

  it('reaches every preset from a scene, within the slot limit', () => {
    const reachable = new Set<number>()
    for (const s of scenes) {
      expect(s.slots.length).toBeLessThanOrEqual(SLOTS_PER_SCENE)
      s.slots.forEach((slot) => reachable.add(slot))
    }
    for (const p of presets) expect(reachable.has(p.bankSlot), p.id).toBe(true)
  })
})
