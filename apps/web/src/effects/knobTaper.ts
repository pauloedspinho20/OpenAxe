/**
 * Knob travel that isn't linear in the param's own unit (issue #595).
 *
 * HardwareKnob moves linearly between its min and max. For a filter cutoff
 * of 20 Hz..20 kHz or an envelope time of 1 ms..10 s that puts almost all of
 * the useful range in the first few degrees, so a tapered field drives the
 * knob over a 0..1 "position" instead and converts at the edges: the store,
 * the core and MIDI mappings still see the param's real value.
 *
 *  - 'log': equal travel per ratio (min must be > 0) - times, frequencies.
 *  - 'cubic': fine control near min - glide.
 *  - 'cubic-bipolar': fine control around the centre of a symmetric range -
 *    detune, where a few cents matter far more than a few semitones.
 *
 * A field with `detents` instead steps through a fixed list of values.
 */

export type KnobTaper = 'log' | 'cubic' | 'cubic-bipolar'

export interface TaperableField {
  min: number
  max: number
  step: number
  defaultValue: number
  formatValue: (value: number) => string
  taper?: KnobTaper
  detents?: readonly number[]
}

/** What to hand HardwareKnob, and how to convert its value back. */
export interface KnobMapping {
  min: number
  max: number
  step: number
  defaultValue: number
  /** Param value -> knob value. */
  toKnob: (value: number) => number
  /** Knob value -> param value. */
  fromKnob: (knob: number) => number
  /** Formats a knob value as the param it stands for. */
  formatValue: (knob: number) => string
}

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v))

function nearestIndex(values: readonly number[], v: number): number {
  let best = 0
  for (let i = 1; i < values.length; i++) {
    if (Math.abs((values[i] ?? 0) - v) < Math.abs((values[best] ?? 0) - v)) best = i
  }
  return best
}

export function knobMapping(field: TaperableField): KnobMapping {
  const { min, max } = field
  if (field.detents && field.detents.length > 1) {
    const detents = field.detents
    const fromKnob = (k: number) => detents[clamp(Math.round(k), 0, detents.length - 1)] ?? min
    return {
      min: 0,
      max: detents.length - 1,
      step: 1,
      defaultValue: nearestIndex(detents, field.defaultValue),
      toKnob: (v) => nearestIndex(detents, v),
      fromKnob,
      formatValue: (k) => field.formatValue(fromKnob(k)),
    }
  }

  let toKnob: (v: number) => number
  let fromKnob: (k: number) => number
  let kMin = 0
  switch (field.taper) {
    case 'log': {
      const lo = Math.max(min, 1e-6)
      const span = Math.log(max / lo)
      toKnob = (v) => Math.log(clamp(v, lo, max) / lo) / span
      fromKnob = (k) => lo * Math.exp(clamp(k, 0, 1) * span)
      break
    }
    case 'cubic':
      toKnob = (v) => Math.cbrt((clamp(v, min, max) - min) / (max - min))
      fromKnob = (k) => min + (max - min) * clamp(k, 0, 1) ** 3
      break
    case 'cubic-bipolar': {
      const half = (max - min) / 2
      const mid = min + half
      kMin = -1
      toKnob = (v) => Math.cbrt((clamp(v, min, max) - mid) / half)
      fromKnob = (k) => mid + half * clamp(k, -1, 1) ** 3
      break
    }
    default:
      return {
        min,
        max,
        step: field.step,
        defaultValue: field.defaultValue,
        toKnob: (v) => v,
        fromKnob: (k) => k,
        formatValue: field.formatValue,
      }
  }
  // Round the param value to the field's step so the store holds tidy numbers.
  const snap = (v: number) => {
    const s = field.step > 0 ? Math.round(v / field.step) * field.step : v
    return clamp(Number(s.toFixed(6)), min, max)
  }
  return {
    min: kMin,
    max: 1,
    step: 0.001,
    defaultValue: toKnob(field.defaultValue),
    toKnob,
    fromKnob: (k) => snap(fromKnob(k)),
    formatValue: (k) => field.formatValue(snap(fromKnob(k))),
  }
}
