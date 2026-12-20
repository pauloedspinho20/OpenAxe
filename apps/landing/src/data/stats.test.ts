import { describe, expect, it } from 'vitest'
import { BLOCK_OPTIONS } from '../../../web/src/components/grid/blockOptions'
import { STATS } from './stats'

describe('STATS', () => {
  it('counts only blocks the palette offers', () => {
    expect(STATS.blockTypes).toBe(BLOCK_OPTIONS.length)
    expect(BLOCK_OPTIONS.some((o) => o.kind === 'space')).toBe(false)
  })

  it('counts effects without the cab, mixer, relays or gear', () => {
    const notEffects = ['cab', 'mixer', 'send', 'return', 'amp', 'pedal', 'amp-cab', 'outboard']
    expect(STATS.effects).toBeLessThan(STATS.blockTypes - notEffects.length + 1)
  })
})
