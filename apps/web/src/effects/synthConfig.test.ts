import { describe, expect, it } from 'vitest'
import { getParamSchema } from './paramSchema'
import { SYNTH_CONFIG_FIELDS, synthConfigCode } from './synthConfig'

describe('synth config map (#595)', () => {
  it('numbers the fields as OpenAxeSynthConfigField does', () => {
    // packages/core/include/openaxe/api.h: kOsc1Range = 0 ... kOctave = 15.
    const ordinals = Object.values(SYNTH_CONFIG_FIELDS).map((f) => f.field)
    expect(ordinals).toEqual(Array.from({ length: 16 }, (_, i) => i))
  })

  it('codes each value as the core expects', () => {
    expect(synthConfigCode('osc1Range', 'lo')).toEqual({ field: 0, code: 0 })
    expect(synthConfigCode('osc2Wave', 'narrow')).toEqual({ field: 4, code: 5 })
    expect(synthConfigCode('osc3Wave', 'reverse-saw')).toEqual({ field: 5, code: 6 })
    expect(synthConfigCode('osc3Wave', 'saw')).toEqual({ field: 5, code: 2 })
    expect(synthConfigCode('midiChannel', 'omni')).toEqual({ field: 9, code: 0 })
    expect(synthConfigCode('midiChannel', '16')).toEqual({ field: 9, code: 16 })
    expect(synthConfigCode('octave', '+2')).toEqual({ field: 15, code: 2 })
    expect(synthConfigCode('osc3KeyTrack', 'off')).toEqual({ field: 6, code: 0 })
    expect(synthConfigCode('osc1Wave', 'reverse-saw')).toBeUndefined()
    expect(synthConfigCode('cutoff', 'x')).toBeUndefined()
  })

  it('defaults every selector to a value it offers', () => {
    for (const def of Object.values(SYNTH_CONFIG_FIELDS)) {
      expect(def.options.map((o) => o.value)).toContain(def.defaultValue)
    }
  })

  it('keeps the main panel to a handful of controls', () => {
    const schema = getParamSchema('synth')
    const main = schema.filter((f) => !f.detailsOnly).map((f) => f.key)
    expect(main).toEqual([
      'source',
      'cutoff',
      'emphasis',
      'contour_amount',
      'glide',
      'blend',
      'level',
    ])
    // Every core param and every selector is reachable from the dialog.
    expect(schema.filter((f) => f.control === 'knob')).toHaveLength(31)
    expect(schema.filter((f) => f.control === 'select')).toHaveLength(16)
  })
})
