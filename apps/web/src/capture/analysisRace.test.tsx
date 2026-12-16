// @vitest-environment jsdom
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import { CaptureView } from './CaptureView'
import { useCaptureStore } from './captureStore'
import * as captureWasm from './captureWasm'
import { encodeWavF32 } from './wavCodec'

type Analysis = captureWasm.CaptureAnalysisResult

const analysisWithDelay = (delaySamples: number): Analysis => ({
  ...captureWasm.analyzeCapturePairFallback(new Float32Array(0), new Float32Array(0), 48000),
  delaySamples,
  alignedLength: 1000,
  valid: true,
})

const wavFile = (name: string, value: number) => {
  const blob = encodeWavF32(new Float32Array(4800).fill(value), 48000)
  return new File([blob], name, { type: 'audio/wav' })
}

describe('CaptureView analysis', () => {
  beforeEach(() => {
    useCaptureStore.getState().resetAll()
    vi.restoreAllMocks()
  })

  it('ignores a slower analysis of files that were replaced meanwhile', async () => {
    const pending: Array<(a: Analysis) => void> = []
    vi.spyOn(captureWasm, 'analyzeCapturePair').mockImplementation(
      () => new Promise<Analysis>((resolve) => pending.push(resolve)),
    )
    render(<CaptureView active={true} rig={null} context={null} onSwitchToRig={() => {}} />)

    const input = screen.getByLabelText('Upload input dry reference WAV')
    const output = screen.getByLabelText('Upload output recorded WAV')
    fireEvent.change(input, { target: { files: [wavFile('in.wav', 0.1)] } })
    fireEvent.change(output, { target: { files: [wavFile('out-a.wav', 0.2)] } })
    await waitFor(() => expect(pending).toHaveLength(1))

    // Replace the output while the first analysis is still running.
    fireEvent.change(output, { target: { files: [wavFile('out-b.wav', 0.3)] } })
    await waitFor(() => expect(pending).toHaveLength(2))

    pending[1]!(analysisWithDelay(222)) // newer run finishes first
    await waitFor(() => expect(useCaptureStore.getState().analysis?.delaySamples).toBe(222))
    pending[0]!(analysisWithDelay(111)) // stale run finishes last
    await new Promise((r) => setTimeout(r, 20))

    expect(useCaptureStore.getState().analysis?.delaySamples).toBe(222)
    expect(useCaptureStore.getState().analyzing).toBe(false)
  })
})
