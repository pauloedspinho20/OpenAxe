// @vitest-environment node
import { describe, expect, it } from 'vitest'
import { decodeWavFile, encodeWavF32 } from '../capture/wavCodec'
import {
  TONE2VEC_MAX_SECONDS,
  TONE2VEC_SAMPLE_RATE,
  computeWaveformPeaks,
  decodeAudioToMono,
  defaultTrimRange,
  formatSimilarityPercent,
  prepareTone2VecWav,
} from './audioPrep'

function makeTone(sampleRate: number, seconds: number, freq = 220, amp = 0.5): Float32Array {
  const len = Math.round(sampleRate * seconds)
  const out = new Float32Array(len)
  for (let i = 0; i < len; i++) {
    out[i] = amp * Math.sin((2 * Math.PI * freq * i) / sampleRate)
  }
  return out
}

describe('tone3000 audioPrep', () => {
  it('decodes a WAV blob without AudioContext and prepares 48 kHz 24-bit mono WAV', async () => {
    const src = makeTone(44100, 3)
    const inputBlob = encodeWavF32(src, 44100)

    const decoded = await decodeAudioToMono(inputBlob, null)
    expect(decoded.sampleRate).toBe(44100)
    expect(decoded.durationSec).toBeCloseTo(3, 2)

    const prepared = prepareTone2VecWav(decoded, { startSec: 0.5, endSec: 2.5 })
    expect(prepared.sampleRate).toBe(TONE2VEC_SAMPLE_RATE)
    expect(prepared.durationSec).toBeCloseTo(2, 2)

    const buf = await prepared.blob.arrayBuffer()
    const view = new DataView(buf)
    // PCM format = 1, 1 channel, 48000 Hz, 24-bit
    expect(view.getUint16(20, true)).toBe(1)
    expect(view.getUint16(22, true)).toBe(1)
    expect(view.getUint32(24, true)).toBe(48000)
    expect(view.getUint16(34, true)).toBe(24)

    const roundTrip = decodeWavFile(buf)
    expect(roundTrip.sampleRate).toBe(48000)
    expect(roundTrip.samples.length).toBe(96000)
  })

  it('rejects clips shorter than 2 seconds', () => {
    const samples = makeTone(48000, 1.5)
    expect(() => prepareTone2VecWav({ samples, sampleRate: 48000, durationSec: 1.5 })).toThrow(
      /too short/i,
    )
  })

  it('rejects a trim window shorter than 2 seconds', () => {
    const samples = makeTone(48000, 5)
    expect(() =>
      prepareTone2VecWav(
        { samples, sampleRate: 48000, durationSec: 5 },
        { startSec: 1, endSec: 2.2 },
      ),
    ).toThrow(/too short/i)
  })

  it('rejects silent audio regions locally before upload', () => {
    const samples = new Float32Array(48000 * 3)
    expect(() => prepareTone2VecWav({ samples, sampleRate: 48000, durationSec: 3 })).toThrow(
      /silent/i,
    )
  })

  it('clamps selections longer than 60 seconds to 60 seconds', () => {
    const samples = makeTone(8000, 65)
    const prepared = prepareTone2VecWav(
      { samples, sampleRate: 8000, durationSec: 65 },
      { startSec: 0, endSec: 65 },
    )
    expect(prepared.endSec - prepared.startSec).toBe(TONE2VEC_MAX_SECONDS)
    expect(prepared.durationSec).toBeCloseTo(TONE2VEC_MAX_SECONDS, 1)
  })

  it('picks a sensible default trim range for short and long clips', () => {
    expect(defaultTrimRange(12)).toEqual({ startSec: 0, endSec: 12 })
    expect(defaultTrimRange(120)).toEqual({ startSec: 0, endSec: 20 })
  })

  it('computes normalized waveform peaks in [0, 1]', () => {
    const samples = new Float32Array([0, 0.2, 0.5, 0.1, 0.25, 0.05])
    const peaks = computeWaveformPeaks(samples, 3)
    expect(peaks).toHaveLength(3)
    expect(Math.max(...peaks)).toBeCloseTo(1, 5)
    expect(peaks[0]).toBeCloseTo(0.4, 5)
    expect(peaks[1]).toBeCloseTo(1, 5)
    expect(peaks[2]).toBeCloseTo(0.5, 5)
  })

  it('formats cosine similarity as a clamped percentage', () => {
    expect(formatSimilarityPercent(0.924)).toBe('92%')
    expect(formatSimilarityPercent(-0.1)).toBe('0%')
    expect(formatSimilarityPercent(1.2)).toBe('100%')
  })
})
