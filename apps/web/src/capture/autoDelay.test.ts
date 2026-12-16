import { describe, expect, it } from 'vitest'

import { autoDelaySamples } from './captureWasm'
import { useCaptureStore } from './captureStore'
import type { CaptureAnalysisResult } from './captureWasm'

const analysis = (referenceDetected: boolean): CaptureAnalysisResult => ({
  delaySamples: 172,
  endDelaySamples: 172,
  clockDriftSamples: 0,
  driftAnchorSamples: 0,
  driftSpanSamples: 0,
  referenceDetected,
  inputClippedSamples: 0,
  outputClippedSamples: 0,
  alignedLength: 1000,
  polarityInverted: false,
  valid: true,
  delayMs: 3.58,
  peakCorrelation: 0.36,
  inputPeakDb: -9,
  outputPeakDb: -3,
  noiseFloorDb: -80,
  snrDb: 30,
  loudnessDb: -18,
})

describe('autoDelaySamples', () => {
  it('removes the measured onset on our reference sweep', () => {
    expect(autoDelaySamples(analysis(true))).toBe(172)
  })

  it('leaves latency in on any other pair (a correlation peak is past the onset)', () => {
    expect(autoDelaySamples(analysis(false))).toBe(0)
  })

  it('is what a new analysis starts from', () => {
    useCaptureStore.getState().setAnalysis(analysis(false))
    expect(useCaptureStore.getState().manualDelaySamples).toBe(0)
    useCaptureStore.getState().setAnalysis(analysis(true))
    expect(useCaptureStore.getState().manualDelaySamples).toBe(172)
  })
})

describe('isReferenceSweep', () => {
  it('recognises our reference sweep and nothing else', async () => {
    const { generateReferenceSweepFallback, isReferenceSweep } = await import('./captureWasm')
    for (const sec of [1.5, 4, 12]) {
      const ref = generateReferenceSweepFallback(48000, sec)
      expect(isReferenceSweep(ref, 48000)).toBe(true)
      const noisy = ref.map((v, i) => v + 0.3 * Math.sin(i * 0.37))
      expect(isReferenceSweep(noisy, 48000)).toBe(false)
    }
    const song = new Float32Array(48000 * 10).map((_, i) => 0.2 * Math.sin(i * 0.05))
    expect(isReferenceSweep(song, 48000)).toBe(false)
  })
})
