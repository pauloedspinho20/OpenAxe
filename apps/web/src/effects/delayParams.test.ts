import { describe, expect, it } from 'vitest'
// @ts-expect-error - generated worklet module, no types
import { DELAY_PARAMS } from '../../public/wasm-core/generatedParams.js'
import { PARAM_RANGES } from './generatedParamRanges'
import { EFFECT_PARAM_SCHEMAS } from './paramSchema'
import { mapStringParam, unmapStringParam } from './stringParamMaps'

describe('delay params', () => {
  it('offers the tape type on the Tape model only, Classic first', () => {
    const field = EFFECT_PARAM_SCHEMAS.delay.find((f) => f.key === 'tape_type')
    if (field?.control !== 'select') throw new Error('tape_type should be a select')
    expect(field.defaultValue).toBe('classic')
    expect(field.visible?.({ model: 'tape' })).toBe(true)
    expect(field.visible?.({ model: 'analog' })).toBe(false)
    expect(field.options.map((o) => mapStringParam('delay', 'tape_type', o.value))).toEqual([0, 1])
    expect(unmapStringParam('delay', 'tape_type', 1)).toBe('machine')
  })

  // Recorded plugin automation depends on all three: params are addressed by
  // index, and stored as a fraction of their range.
  it('keeps the Mix and Level slots and the model range it always had', () => {
    expect(DELAY_PARAMS.mix).toBe(8)
    expect(DELAY_PARAMS.level).toBe(9)
    expect(PARAM_RANGES.delay.model).toEqual({ min: 0, max: 2 })
  })
})
