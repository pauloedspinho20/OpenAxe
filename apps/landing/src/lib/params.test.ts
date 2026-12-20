import { describe, expect, it } from 'vitest'
import { getParamSchema } from '../../../web/src/effects/paramSchema'
import { defaultValues, paramRow, paramRows } from './params'

describe('paramRows', () => {
  it('lists every control of a block, in the app’s order', () => {
    const rows = paramRows('delay')
    const schema = getParamSchema('delay', defaultValues('delay'))
    expect(rows.map((r) => r.key)).toEqual(schema.map((f) => f.key))
    expect(rows.length).toBeGreaterThan(0)
  })

  it('formats knob ranges and defaults with the app’s own formatter', () => {
    const values = defaultValues('delay')
    const knob = getParamSchema('delay', values).find((f) => f.control === 'knob')
    if (knob?.control !== 'knob') throw new Error('delay has no knob')
    const row = paramRow(knob, values)
    expect(row.range).toBe(`${knob.formatValue(knob.min)} to ${knob.formatValue(knob.max)}`)
    expect(row.defaultValue).toBe(knob.formatValue(knob.defaultValue))
  })

  it('names select options by label, not value', () => {
    const select = {
      key: 'model',
      label: 'Model',
      control: 'select' as const,
      options: [
        { value: 'tape', label: 'Tape' },
        { value: 'bbd', label: 'Analog' },
      ],
      defaultValue: 'bbd',
    }
    expect(paramRow(select, {})).toMatchObject({ range: 'Tape, Analog', defaultValue: 'Analog' })
  })

  it('reads toggles as on/off and flags controls hidden by another setting', () => {
    const toggle = {
      key: 'sync',
      label: 'Sync',
      control: 'toggle' as const,
      buttonLabel: 'SYNC',
      ariaLabel: 'Tempo sync',
      min: 0,
      max: 1,
      defaultValue: 1,
      visible: (v: Record<string, unknown>) => v.mode === 'free',
    }
    expect(paramRow(toggle, { mode: 'tap' })).toMatchObject({
      range: 'On / off',
      defaultValue: 'On',
      conditional: true,
    })
  })
})
