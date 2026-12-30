import { describe, expect, it } from 'vitest'
import coreSchema from '../../../../packages/core/param_schema.json'
import { getParamSchema } from './paramSchema'
import { unmapStringParam } from './stringParamMaps'
import {
  hasPolyShape,
  POLY_SYNTH_CONFIG_FIELDS,
  SYNTH_CONFIG_FIELDS,
  isSynthConfigKey,
  synthConfigCode,
  togglePolyShape,
} from './synthConfig'

describe('synth config map (#595)', () => {
  it('numbers the fields as OpenAxeSynthConfigField does', () => {
    // packages/core/include/openaxe/api.h: kOsc1Range = 0 ... kOctave = 15.
    const ordinals = Object.values(SYNTH_CONFIG_FIELDS).map((f) => f.field)
    expect(ordinals).toEqual(Array.from({ length: 16 }, (_, i) => i))
  })

  it('codes each value as the core expects', () => {
    expect(synthConfigCode('synth', 'osc1Range', 'lo')).toEqual({ field: 0, code: 0 })
    expect(synthConfigCode('synth', 'osc2Wave', 'narrow')).toEqual({ field: 4, code: 5 })
    expect(synthConfigCode('synth', 'osc3Wave', 'reverse-saw')).toEqual({ field: 5, code: 6 })
    expect(synthConfigCode('synth', 'osc3Wave', 'saw')).toEqual({ field: 5, code: 2 })
    expect(synthConfigCode('synth', 'midiChannel', 'omni')).toEqual({ field: 9, code: 0 })
    expect(synthConfigCode('synth', 'midiChannel', '16')).toEqual({ field: 9, code: 16 })
    expect(synthConfigCode('synth', 'octave', '+2')).toEqual({ field: 15, code: 2 })
    expect(synthConfigCode('synth', 'osc3KeyTrack', 'off')).toEqual({ field: 6, code: 0 })
    expect(synthConfigCode('synth', 'osc1Wave', 'reverse-saw')).toBeUndefined()
    expect(synthConfigCode('synth', 'cutoff', 'x')).toBeUndefined()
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

describe('P-Synth config', () => {
  it('has the 17 fields of OpenAxePolySynthConfigField, with defaults among their options', () => {
    const fields = Object.values(POLY_SYNTH_CONFIG_FIELDS)
    expect(fields.map((f) => f.field)).toEqual(Array.from({ length: 17 }, (_, i) => i))
    for (const def of fields) expect(def.options.map((o) => o.value)).toContain(def.defaultValue)
  })

  it('codes a setting by its own kind, where the two synths share a key', () => {
    expect(synthConfigCode('poly-synth', 'source', 'midi')).toEqual({ field: 12, code: 0 })
    expect(synthConfigCode('synth', 'source', 'midi')).toEqual({ field: 8, code: 0 })
    expect(synthConfigCode('poly-synth', 'oscARange', "2'")).toEqual({ field: 0, code: 4 })
    expect(synthConfigCode('poly-synth', 'octave', '-2')).toEqual({ field: 16, code: -2 })
    expect(synthConfigCode('poly-synth', 'osc1Range', "8'")).toBeUndefined()
    expect(isSynthConfigKey('synth', 'unison')).toBe(false)
    expect(isSynthConfigKey('delay', 'source')).toBe(false)
  })

  it("reads both synths' Character back as a knob, not a compressor mode", () => {
    expect(unmapStringParam('synth', 'character', 0.2)).toBeUndefined()
    expect(unmapStringParam('poly-synth', 'character', 1)).toBeUndefined()
    expect(unmapStringParam('compressor', 'character', 1)).toBe('opto')
  })

  it('adds and removes one wave of the mix', () => {
    expect(togglePolyShape('saw', 4)).toBe('saw-pulse')
    expect(togglePolyShape('saw-pulse', 1)).toBe('pulse')
    expect(togglePolyShape('pulse', 4)).toBe('off')
    expect(togglePolyShape('saw-triangle', 4)).toBe('all')
    expect(hasPolyShape('triangle-pulse', 1)).toBe(false)
    expect(hasPolyShape('triangle-pulse', 2)).toBe(true)
    expect(hasPolyShape('unknown', 1)).toBe(false)
  })

  it('schema covers every core param with its range, and every config field', () => {
    const schema = getParamSchema('poly-synth')
    const core = coreSchema.effects['poly-synth'].params
    for (const { symbol, min, max } of core) {
      expect(schema.find((f) => f.key === symbol)).toMatchObject({ control: 'knob', min, max })
    }
    expect(schema).toHaveLength(core.length + 17)
    expect(schema.filter((f) => !f.detailsOnly).map((f) => f.key)).toEqual([
      'source',
      'cutoff',
      'resonance',
      'env_amount',
      'a_release',
      'blend',
      'level',
    ])
  })
})
