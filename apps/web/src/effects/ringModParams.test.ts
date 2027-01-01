import { describe, expect, it } from 'vitest'
import ringModSource from '../../../../packages/core/src/dsp/ring_mod.cpp?raw'
import { EFFECT_PARAM_SCHEMAS } from './paramSchema'

describe('ring mod', () => {
  const fields = EFFECT_PARAM_SCHEMAS['ring-mod'] ?? []

  // A block the app never sent a value for plays the engine's default, so the
  // knob has to start there too.
  it('starts at the engine defaults', () => {
    const match = ringModSource.match(/kParamCount> params\{([^}]*)\}/)
    expect(match, 'the defaults in ring_mod.cpp moved; update this test').not.toBeNull()
    const engine = (match?.[1] ?? '').split(',').map((n) => Number.parseFloat(n))
    // The engine owns Mix, which comes last.
    const web = fields.filter((f) => f.key !== 'mix').map((f) => f.defaultValue)
    expect(web).toEqual(engine)
  })

  it('shows slow frequencies with a decimal and full Tone as off', () => {
    const format = (key: string, value: number) => {
      const field = fields.find((f) => f.key === key)
      return field?.control === 'knob' ? field.formatValue(value) : undefined
    }
    expect(format('frequency', 4.5)).toContain('4.5')
    expect(format('frequency', 400)).toBe('400Hz')
    expect(format('tone', 20000)).toBe('Off')
  })
})
