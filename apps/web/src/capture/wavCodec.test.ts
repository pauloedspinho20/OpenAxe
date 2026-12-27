import { describe, expect, it } from 'vitest'

import {
  analyzeCapturePairFallback,
  applyCaptureAlignment,
  generateReferenceSweepFallback,
} from './captureWasm'
import { decodeWavFile, encodeWavF32, encodeWavPcm24, resampleMono } from './wavCodec'

function buildPcm16Wav(samples: number[][], sampleRate: number): ArrayBuffer {
  const channels = samples.length
  const frames = samples[0]!.length
  const dataBytes = frames * channels * 2
  const buf = new ArrayBuffer(44 + dataBytes)
  const view = new DataView(buf)
  const writeStr = (off: number, s: string) => {
    for (let i = 0; i < 4; i++) view.setUint8(off + i, s.charCodeAt(i))
  }
  writeStr(0, 'RIFF')
  view.setUint32(4, 36 + dataBytes, true)
  writeStr(8, 'WAVE')
  writeStr(12, 'fmt ')
  view.setUint32(16, 16, true)
  view.setUint16(20, 1, true)
  view.setUint16(22, channels, true)
  view.setUint32(24, sampleRate, true)
  view.setUint32(28, sampleRate * channels * 2, true)
  view.setUint16(32, channels * 2, true)
  view.setUint16(34, 16, true)
  writeStr(36, 'data')
  view.setUint32(40, dataBytes, true)

  let offset = 44
  for (let f = 0; f < frames; f++) {
    for (let ch = 0; ch < channels; ch++) {
      const s = Math.max(-1, Math.min(1, samples[ch]![f]!))
      view.setInt16(offset, Math.round(s * 32767), true)
      offset += 2
    }
  }
  return buf
}

describe('wavCodec & capture alignment fallback', () => {
  it('round-trips Float32 WAV encoding and decoding', async () => {
    const src = new Float32Array([0, 0.25, -0.5, 0.875, -0.99])
    const blob = encodeWavF32(src, 48000)
    const buf = await blob.arrayBuffer()
    const decoded = decodeWavFile(buf)

    expect(decoded.sampleRate).toBe(48000)
    expect(decoded.sourceChannels).toBe(1)
    expect(decoded.samples.length).toBe(src.length)
    for (let i = 0; i < src.length; i++) {
      expect(decoded.samples[i]).toBeCloseTo(src[i]!, 5)
    }
  })

  it('round-trips 24-bit PCM WAV encoding and decoding', async () => {
    const src = new Float32Array([0, 0.25, -0.5, 0.875, -1, 1, 1.5, -1.5])
    const blob = encodeWavPcm24(src, 48000)
    const buf = await blob.arrayBuffer()
    expect(buf.byteLength).toBe(44 + src.length * 3)
    const decoded = decodeWavFile(buf)

    expect(decoded.sampleRate).toBe(48000)
    expect(decoded.sourceChannels).toBe(1)
    expect(decoded.samples.length).toBe(src.length)
    expect(decoded.samples[0]).toBeCloseTo(0, 5)
    expect(decoded.samples[1]).toBeCloseTo(0.25, 5)
    expect(decoded.samples[2]).toBeCloseTo(-0.5, 5)
    expect(decoded.samples[3]).toBeCloseTo(0.875, 5)
    expect(decoded.samples[4]).toBeCloseTo(-1, 5)
    expect(decoded.samples[5]).toBeCloseTo(1, 5)
    // Out-of-range inputs clamp cleanly to [-1, 1]
    expect(decoded.samples[6]).toBeCloseTo(1, 5)
    expect(decoded.samples[7]).toBeCloseTo(-1, 5)
  })

  it('decodes stereo PCM16 and folds to mono', () => {
    const buf = buildPcm16Wav(
      [
        [0.5, -0.5, 0.25],
        [-0.5, -0.5, 0.75],
      ],
      44100,
    )
    const decoded = decodeWavFile(buf)
    expect(decoded.sampleRate).toBe(44100)
    expect(decoded.sourceChannels).toBe(2)
    expect(decoded.samples[0]).toBeCloseTo(0, 3)
    expect(decoded.samples[1]).toBeCloseTo(-0.5, 3)
    expect(decoded.samples[2]).toBeCloseTo(0.5, 3)
  })

  it('resamples mono audio cleanly with Lanczos kernel', () => {
    const srIn = 44100
    const srOut = 48000
    const nIn = 4410
    const input = new Float32Array(nIn)
    for (let i = 0; i < nIn; i++) {
      input[i] = Math.sin((2 * Math.PI * 440 * i) / srIn)
    }
    const out = resampleMono(input, srIn, srOut)
    expect(out.length).toBe(4800)
    // Interior sample matches analytical 440 Hz sine at 48 kHz
    const idx = 2400
    expect(out[idx]).toBeCloseTo(Math.sin((2 * Math.PI * 440 * idx) / srOut), 2)
  })

  it('recovers delay and polarity in TS fallback analyzer', () => {
    const ref = generateReferenceSweepFallback(48000, 1.2)
    const wet = new Float32Array(ref.length)
    const delay = 73
    for (let i = delay; i < wet.length; i++) {
      wet[i] = -Math.tanh(2.0 * ref[i - delay]!)
    }

    const analysis = analyzeCapturePairFallback(ref, wet, 48000)
    expect(analysis.valid).toBe(true)
    expect(analysis.delaySamples).toBe(delay)
    expect(analysis.polarityInverted).toBe(true)

    const aligned = applyCaptureAlignment(
      ref,
      wet,
      analysis.delaySamples,
      analysis.polarityInverted,
    )
    expect(aligned.input.length).toBe(ref.length - delay)
    const post = analyzeCapturePairFallback(aligned.input, aligned.output, 48000)
    expect(post.delaySamples).toBe(0)
    expect(post.polarityInverted).toBe(false)
  })
})
