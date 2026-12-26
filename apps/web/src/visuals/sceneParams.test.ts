import { describe, expect, it } from 'vitest'

import { ParamReader, namedOptions, paramGroup } from './sceneParams'

const g = paramGroup('Test')
const params = [
  g.number('size', 'Size', [0, 2, 0.1], 1.5),
  g.toggle('on', 'On', true),
  g.select('mode', 'Mode', namedOptions(['A', 'B']), 'B'),
  g.action('go', 'Go'),
]

describe('ParamReader', () => {
  it('falls back to the definition for missing or malformed values', () => {
    const p = new ParamReader(params, { size: NaN, on: 'yes', mode: 3 })
    expect([p.num('size'), p.bool('on'), p.str('mode')]).toEqual([1.5, true, 'B'])
  })

  it('reads the latest values, including falsy ones', () => {
    const p = new ParamReader(params, {})
    p.set({ size: 0, on: false, mode: 'A' })
    expect([p.num('size'), p.bool('on'), p.str('mode')]).toEqual([0, false, 'A'])
  })
})
