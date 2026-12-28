import { describe, expect, it } from 'vitest'
// @ts-expect-error - generated worklet module, no types
import { COMPRESSOR_PARAMS } from '../../public/wasm-core/generatedParams.js'
import { EFFECT_PARAM_SCHEMAS } from './paramSchema'

describe('compressor params', () => {
  it('starts with the sidechain filter off, and says so', () => {
    const field = EFFECT_PARAM_SCHEMAS.compressor.find((f) => f.key === 'sidechain_hpf')
    if (field?.control !== 'knob') throw new Error('sidechain_hpf should be a knob')
    expect(field.defaultValue).toBe(field.min)
    expect(field.formatValue(field.defaultValue)).toBe('Off')
    expect(field.formatValue(120)).toBe('120Hz')
  })

  // Recorded plugin automation addresses params by index.
  it('keeps the older params in their slots', () => {
    expect(COMPRESSOR_PARAMS).toMatchObject({
      threshold: 0,
      character: 6,
      mix: 7,
      sidechain_hpf: 8,
    })
  })
})
