import { describe, expect, it } from 'vitest'
// @ts-expect-error - generated worklet module, no types
import { ROTARY_PARAMS } from '../../public/wasm-core/generatedParams.js'
import { EFFECT_PARAM_SCHEMAS } from './paramSchema'

describe('rotary params', () => {
  it('starts Mic Spread at the angle the sound always had', () => {
    const spread = EFFECT_PARAM_SCHEMAS.rotary.find((f) => f.key === 'spread')
    expect(spread).toMatchObject({ min: 0, max: 180, defaultValue: 180 })
  })

  // Recorded plugin automation depends on it: params are addressed by index.
  it('keeps the Mix slot it always had', () => {
    expect(ROTARY_PARAMS.mix).toBe(7)
  })
})
