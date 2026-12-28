import { describe, expect, it } from 'vitest'
// @ts-expect-error - generated worklet module, no types
import { FLANGER_PARAMS } from '../../public/wasm-core/generatedParams.js'
import { PARAM_RANGES } from './generatedParamRanges'
import { EFFECT_PARAM_SCHEMAS } from './paramSchema'
import { mapStringParam, unmapStringParam } from './stringParamMaps'

describe('flanger params', () => {
  it('sends polarity to the core as 0 or 1 and reads it back', () => {
    const field = EFFECT_PARAM_SCHEMAS.flanger.find((f) => f.key === 'polarity')
    if (field?.control !== 'select') throw new Error('polarity should be a select')
    expect(field.defaultValue).toBe('positive')
    const codes = field.options.map((o) => mapStringParam('flanger', 'polarity', o.value))
    expect(codes).toEqual([0, 1])
    expect(unmapStringParam('flanger', 'polarity', 1)).toBe('negative')
  })

  it('sends through-zero to the core as 0, 1 or 2, off to start with', () => {
    const field = EFFECT_PARAM_SCHEMAS.flanger.find((f) => f.key === 'through_zero')
    if (field?.control !== 'select') throw new Error('through_zero should be a select')
    expect(field.defaultValue).toBe('off')
    const codes = field.options.map((o) => mapStringParam('flanger', 'through_zero', o.value))
    expect(codes).toEqual([0, 1, 2])
    expect(unmapStringParam('flanger', 'through_zero', 2)).toBe('cancel')
  })

  // Recorded plugin automation depends on both: params are addressed by index,
  // and stored as a fraction of their range.
  it('keeps the Mix slot and the feedback range it always had', () => {
    expect(FLANGER_PARAMS.mix).toBe(4)
    expect(PARAM_RANGES.flanger.feedback).toEqual({ min: 0, max: 0.9 })
  })
})
