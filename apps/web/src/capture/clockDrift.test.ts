// @vitest-environment node
import { describe, expect, it } from 'vitest'

import { applyCaptureAlignment, driftCorrectionFor } from './captureWasm'

// A sum of sines below 16 kHz, so it can be evaluated exactly at any
// fractional time: the drifted output is exact, and any error left after
// correction is the correction's own.
const FREQS = [97, 311, 829, 1543, 2711, 4409, 7121, 11003, 15511]
const signalAt = (t: number) =>
  FREQS.reduce((acc, f, i) => acc + Math.sin((2 * Math.PI * f * t) / 48000 + i) / FREQS.length, 0)

function makeInput(n: number): Float32Array {
  const x = new Float32Array(n)
  for (let i = 0; i < n; i++) x[i] = signalAt(i)
  return x
}

/** output[k] = the input at time j where j + delay + rate * (j - anchor) = k (a slow clock slip). */
function drifted(n: number, delay: number, rate: number, anchor: number) {
  const out = new Float32Array(n)
  for (let k = 0; k < n; k++) out[k] = signalAt((k - delay + rate * anchor) / (1 + rate))
  return out
}

const esr = (t: Float32Array, p: Float32Array, from: number, to: number) => {
  let e = 0
  let s = 0
  for (let i = from; i < to; i++) {
    e += (t[i]! - p[i]!) ** 2
    s += t[i]! ** 2
  }
  return e / s
}

describe('applyCaptureAlignment clock drift correction', () => {
  const n = 48000 * 6
  const input = makeInput(n)
  const anchor = 12000
  const span = n - 2 * anchor
  const delay = 120
  const driftSamples = 9
  const output = drifted(n, delay, driftSamples / span, anchor)

  it('without correction the end of the take is misaligned', () => {
    const a = applyCaptureAlignment(input, output, delay, false)
    const len = a.input.length
    expect(esr(a.input, a.output, len - 48000, len - 1000)).toBeGreaterThan(0.5)
  })

  it('with correction the whole take lines up', () => {
    const a = applyCaptureAlignment(input, output, delay, false, {
      driftSamples,
      anchorSamples: anchor,
      spanSamples: span,
    })
    const len = a.input.length
    expect(len).toBeGreaterThan(n - delay - 50)
    expect(esr(a.input, a.output, 1000, 48000)).toBeLessThan(1e-4)
    expect(esr(a.input, a.output, len - 48000, len - 1000)).toBeLessThan(1e-4)
  })

  it('keeps the plain shift when there is no drift to correct', () => {
    const plain = applyCaptureAlignment(input, output, delay, true)
    const same = applyCaptureAlignment(input, output, delay, true, {
      driftSamples: 0,
      anchorSamples: anchor,
      spanSamples: span,
    })
    expect(same.output).toEqual(plain.output)
  })

  it('driftCorrectionFor ignores unmeasured or sub-sample drift', () => {
    expect(driftCorrectionFor(null)).toBeNull()
    expect(
      driftCorrectionFor({ clockDriftSamples: 5, driftAnchorSamples: 0, driftSpanSamples: 0 }),
    ).toBeNull()
    expect(
      driftCorrectionFor({ clockDriftSamples: 0, driftAnchorSamples: 9, driftSpanSamples: 99 }),
    ).toBeNull()
    expect(
      driftCorrectionFor({ clockDriftSamples: -3, driftAnchorSamples: 9, driftSpanSamples: 99 }),
    ).toEqual({ driftSamples: -3, anchorSamples: 9, spanSamples: 99 })
  })
})
