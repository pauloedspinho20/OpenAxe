import { describe, expect, it } from 'vitest'
import { PICKS } from './picks'
import type { Gear } from './types'

const GEARS: Gear[] = ['amp', 'amp-cab', 'pedal', 'cab', 'outboard', 'space']

describe('PICKS', () => {
  it('covers every gear type with at least one shelf', () => {
    for (const gear of GEARS) {
      const p = PICKS[gear]
      expect(p, gear).toBeDefined()
      expect(p.creators.length + p.tones.length, gear).toBeGreaterThan(0)
    }
  })

  it('uses lowercase usernames (the creators filter is case-sensitive)', () => {
    for (const gear of GEARS) {
      for (const c of PICKS[gear].creators) {
        expect(c.username).toBe(c.username.toLowerCase())
        expect(c.username).toMatch(/^[a-z0-9._-]+$/)
      }
    }
  })

  it("never features TONE3000's own account (endorsement risk)", () => {
    for (const gear of GEARS) {
      expect(PICKS[gear].creators.map((c) => c.username)).not.toContain('tone3000')
    }
  })

  it('has no duplicate creators or tone IDs within a gear', () => {
    for (const gear of GEARS) {
      const names = PICKS[gear].creators.map((c) => c.username)
      expect(new Set(names).size, gear).toBe(names.length)
      expect(new Set(PICKS[gear].tones).size, gear).toBe(PICKS[gear].tones.length)
    }
  })

  it('stores only IDs/usernames (no catalog metadata)', () => {
    for (const gear of GEARS) {
      for (const id of PICKS[gear].tones) expect(Number.isInteger(id)).toBe(true)
    }
  })
})
