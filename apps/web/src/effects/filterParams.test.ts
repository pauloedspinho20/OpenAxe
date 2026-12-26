import { describe, expect, it } from 'vitest'
import type { EffectParams } from './Effect'
import { getParamSchema } from './paramSchema'
import { PARAM_RANGES } from './generatedParamRanges'
import { mapStringParam } from './stringParamMaps'

const schema = getParamSchema('filter')

function visibleKeys(values: EffectParams): string[] {
  return schema.filter((f) => !f.visible || f.visible(values)).map((f) => f.key)
}

const ENVELOPE = ['sensitivity', 'env_attack', 'env_release', 'env_direction']
const LFO = ['lfo_rate', 'tempoSync']

describe('filter controls', () => {
  it('shows only what the current type and mode use', () => {
    const pedal = visibleKeys({})
    for (const key of [...ENVELOPE, ...LFO, 'depth', 'slope']) expect(pedal).not.toContain(key)
    expect(pedal).toContain('wah_voice')

    const autoWah = visibleKeys({ type: 'wah', mode: 'env' })
    expect(autoWah).toEqual(expect.arrayContaining([...ENVELOPE, 'depth']))
    for (const key of LFO) expect(autoWah).not.toContain(key)

    const lfoLadder = visibleKeys({ type: 'ladder', mode: 'lfo' })
    expect(lfoLadder).toEqual(expect.arrayContaining([...LFO, 'depth', 'slope']))
    for (const key of [...ENVELOPE, 'wah_voice']) expect(lfoLadder).not.toContain(key)
  })

  it('keeps the envelope controls on the Envelope type in every mode', () => {
    for (const mode of ['pedal', 'env', 'lfo']) {
      expect(visibleKeys({ type: 'envelope', mode })).toEqual(expect.arrayContaining(ENVELOPE))
    }
  })

  it('keeps the set-once envelope controls in the details dialog, so the strip fits one row', () => {
    const inDialog = schema.filter((f) => f.detailsOnly).map((f) => f.key)
    expect(inDialog).toEqual(['env_attack', 'env_release', 'env_direction'])
  })

  it('hides the rate while it follows the tempo', () => {
    const keys = visibleKeys({ mode: 'lfo', tempoSync: '1/4' })
    expect(keys).toContain('tempoSync')
    expect(keys).not.toContain('lfo_rate')
  })

  it('maps every select option to its own core value, covering the whole range', () => {
    for (const field of schema) {
      if (field.control !== 'select' || field.key === 'tempoSync') continue
      const codes = field.options.map((o) => mapStringParam('filter', field.key, o.value))
      expect(codes, field.key).toEqual(field.options.map((_, i) => i))
      const range = PARAM_RANGES.filter[field.key as keyof typeof PARAM_RANGES.filter]
      expect(range.max, field.key).toBe(field.options.length - 1)
    }
  })
})
