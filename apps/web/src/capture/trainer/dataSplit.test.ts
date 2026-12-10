// @vitest-environment node
import { describe, expect, it } from 'vitest'

import { generateReferenceSweepFallback } from '../captureWasm'
import { findActiveRange, splitTrainVal } from './dataSplit'

const SR = 48000
const RF = 4093 // standard preset

describe('findActiveRange', () => {
  it('trims the reference sweep lead/tail silence and calibration bursts', () => {
    const ref = generateReferenceSweepFallback(SR, 18)
    const { start, end } = findActiveRange(ref)
    // Body runs from 0.6 s to total - 1.1 s (0.7 s tail silence + 0.4 s of
    // end bursts); the bursts sit in the 0.4 s before/after it.
    expect(start).toBeGreaterThanOrEqual(Math.floor(0.55 * SR))
    expect(start).toBeLessThanOrEqual(Math.ceil(0.65 * SR))
    expect(end).toBeGreaterThanOrEqual(ref.length - Math.ceil(1.15 * SR))
    expect(end).toBeLessThanOrEqual(ref.length - Math.floor(1.05 * SR))
  })

  it('keeps the whole buffer when there is no sustained material', () => {
    const clicks = new Float32Array(SR * 2)
    for (let i = 0; i < clicks.length; i += 7200) clicks[i] = 0.9
    expect(findActiveRange(clicks)).toEqual({ start: 0, end: clicks.length })
  })
})

describe('splitTrainVal', () => {
  it('holds out the end of the active material, before the trimmed tail', () => {
    const ref = generateReferenceSweepFallback(SR, 18)
    const target = ref.map((x) => Math.tanh(3 * x))
    const { end } = findActiveRange(ref)
    const split = splitTrainVal(ref, target, RF)

    expect(split.validationOverlapsTraining).toBe(false)
    const scored = split.valIn.length - (RF - 1)
    const valStart = end - scored
    // Training stops where scored validation starts: no overlap.
    expect(split.trainIn.length).toBe(valStart)
    // ~15% of the active material is held out.
    expect(scored).toBeGreaterThan(0.12 * (end - Math.floor(0.6 * SR)))
    // History prefix is real input from just before the held-out stretch.
    expect(Array.from(split.valIn.subarray(0, 4))).toEqual(
      Array.from(ref.subarray(valStart - (RF - 1), valStart - (RF - 1) + 4)),
    )
    // The scored stretch contains no tail-burst clicks (the body is clamped to 0.95 peak
    // and bursts are 0.75 sincs, so check the region ends before the bursts start).
    expect(valStart + scored).toBeLessThanOrEqual(ref.length - Math.floor(0.55 * SR))
  })

  it('flags validation that re-uses training audio when the capture is too short', () => {
    // 0.125 s: not enough for the receptive field + one training chunk + held-out audio.
    const ref = new Float32Array(6000).map((_, i) => 0.5 * Math.sin(i * 0.05))
    const split = splitTrainVal(ref, ref, RF)
    expect(split.validationOverlapsTraining).toBe(true)
    expect(split.valIn.length).toBeGreaterThan(RF - 1)
    expect(split.valIn.length).toBe(split.valOut.length)
  })
})
