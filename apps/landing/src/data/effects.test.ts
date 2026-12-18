import { describe, expect, it } from 'vitest'
import { EFFECTS } from './effects'
import { STATS } from './stats'

describe('EFFECTS', () => {
  it('has a summary for every effect the palette offers', () => {
    expect(EFFECTS.filter((e) => !e.summary).map((e) => e.kind)).toEqual([])
  })

  it('agrees with the effect count the site states', () => {
    expect(EFFECTS).toHaveLength(STATS.effects)
  })
})
