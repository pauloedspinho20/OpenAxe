import { describe, expect, it } from 'vitest'
import { knobMapping } from './knobTaper'

const fmt = (v: number) => String(v)

describe('knobMapping (#595)', () => {
  it('is the identity for an untapered field', () => {
    const m = knobMapping({ min: 0, max: 1, step: 0.01, defaultValue: 0.5, formatValue: fmt })
    expect([m.min, m.max, m.step, m.defaultValue]).toEqual([0, 1, 0.01, 0.5])
    expect(m.fromKnob(0.3)).toBe(0.3)
  })

  it('gives a log field equal travel per ratio', () => {
    const m = knobMapping({
      min: 20,
      max: 20000,
      step: 1,
      defaultValue: 1200,
      formatValue: fmt,
      taper: 'log',
    })
    expect(m.fromKnob(0)).toBe(20)
    expect(m.fromKnob(1)).toBe(20000)
    // 20..20000 is three decades: the middle of the knob is 632 Hz.
    expect(m.fromKnob(0.5)).toBe(632)
    expect(m.fromKnob(m.toKnob(1200))).toBe(1200)
  })

  it('keeps fine control around the centre of a bipolar cubic field', () => {
    const m = knobMapping({
      min: -7,
      max: 7,
      step: 0.01,
      defaultValue: 0.07,
      formatValue: fmt,
      taper: 'cubic-bipolar',
    })
    expect(m.min).toBe(-1)
    expect(m.fromKnob(0)).toBe(0)
    expect(m.fromKnob(1)).toBe(7)
    expect(m.fromKnob(-1)).toBe(-7)
    // A tenth of the travel is under a hundredth of the range.
    expect(Math.abs(m.fromKnob(0.1))).toBeLessThan(0.1)
    expect(m.fromKnob(m.toKnob(0.07))).toBeCloseTo(0.07, 2)
  })

  it('steps a detented field through its values', () => {
    const m = knobMapping({
      min: 0,
      max: 1,
      step: 1 / 3,
      defaultValue: 1 / 3,
      formatValue: fmt,
      detents: [0, 1 / 3, 2 / 3, 1],
    })
    expect([m.min, m.max, m.step, m.defaultValue]).toEqual([0, 3, 1, 1])
    expect(m.fromKnob(2)).toBeCloseTo(2 / 3)
    expect(m.toKnob(0.7)).toBe(2)
    expect(m.formatValue(3)).toBe('1')
  })
})
