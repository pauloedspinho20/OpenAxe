/**
 * Client-side audio preparation for TONE3000's Tone2Vec ("Search by Audio") API.
 *
 * Tone2Vec expects a mono, 48 kHz, 24-bit PCM WAV file between 2 and 60 seconds
 * long. Users can drop any browser-decodable audio file (WAV, MP3, FLAC, M4A,
 * OGG); this module decodes it, folds to mono, extracts a 2–60 s window,
 * resamples to 48 kHz using Lanczos-8, and encodes 24-bit PCM WAV.
 */
import { decodeWavFile, encodeWavPcm24, resampleMono } from '../capture/wavCodec'

export const TONE2VEC_SAMPLE_RATE = 48_000
export const TONE2VEC_MIN_SECONDS = 2
export const TONE2VEC_MAX_SECONDS = 60
/** Default trim window length when a user drops a file longer than 30 s. */
export const TONE2VEC_DEFAULT_WINDOW_SECONDS = 20

export interface DecodedMonoAudio {
  samples: Float32Array
  sampleRate: number
  durationSec: number
}

export interface PreparedTone2VecClip {
  blob: Blob
  durationSec: number
  sampleRate: number
  startSec: number
  endSec: number
}

/**
 * Downmixes an AudioBuffer to mono by averaging all channels.
 */
export function downmixAudioBufferToMono(buffer: AudioBuffer): Float32Array {
  const frames = buffer.length
  const channels = buffer.numberOfChannels
  if (channels <= 0 || frames <= 0) return new Float32Array(0)
  if (channels === 1) return new Float32Array(buffer.getChannelData(0))
  const out = new Float32Array(frames)
  const inv = 1 / channels
  for (let ch = 0; ch < channels; ch++) {
    const data = buffer.getChannelData(ch)
    for (let i = 0; i < frames; i++) {
      out[i]! += data[i]! * inv
    }
  }
  return out
}

/**
 * Decodes an uploaded audio File/Blob into mono Float32 samples.
 * Uses AudioContext.decodeAudioData when available (supporting MP3/M4A/OGG/FLAC/WAV)
 * and falls back to the pure-TS WAV decoder when AudioContext is unavailable or
 * when decoding non-standard WAV files.
 */
export async function decodeAudioToMono(
  file: Blob,
  context?: AudioContext | null,
): Promise<DecodedMonoAudio> {
  const buffer = await file.arrayBuffer()
  let lastDecodeErr: unknown = null

  const decodeWithContext = async (ctx: BaseAudioContext): Promise<DecodedMonoAudio> => {
    // decodeAudioData detaches its ArrayBuffer in some browsers; slice a copy.
    const audioBuffer = await ctx.decodeAudioData(buffer.slice(0))
    const samples = downmixAudioBufferToMono(audioBuffer)
    return {
      samples,
      sampleRate: audioBuffer.sampleRate,
      durationSec: samples.length / audioBuffer.sampleRate,
    }
  }

  if (context) {
    try {
      return await decodeWithContext(context)
    } catch (err) {
      lastDecodeErr = err
    }
  } else if (typeof OfflineAudioContext !== 'undefined') {
    try {
      const offline = new OfflineAudioContext(1, 1, TONE2VEC_SAMPLE_RATE)
      return await decodeWithContext(offline)
    } catch (err) {
      lastDecodeErr = err
    }
  }

  try {
    const decoded = decodeWavFile(buffer)
    return {
      samples: decoded.samples,
      sampleRate: decoded.sampleRate,
      durationSec: decoded.samples.length / decoded.sampleRate,
    }
  } catch {
    const reason =
      lastDecodeErr instanceof Error ? lastDecodeErr.message : 'Unsupported audio format'
    throw new Error(`Could not decode audio file (${reason}). Try a WAV, MP3, FLAC, or M4A clip.`)
  }
}

/**
 * Computes a sensible initial [startSec, endSec] selection for a decoded clip.
 * Clips <= 60 s default to the full clip (or first 30 s if > 30 s? Keeping full
 * up to 30 s, and [0, 20] for longer tracks so users can drag to the riff).
 */
export function defaultTrimRange(durationSec: number): { startSec: number; endSec: number } {
  if (durationSec <= TONE2VEC_MAX_SECONDS) {
    return { startSec: 0, endSec: durationSec }
  }
  return { startSec: 0, endSec: Math.min(durationSec, TONE2VEC_DEFAULT_WINDOW_SECONDS) }
}

/**
 * Slices, validates (2–60 s), resamples to 48 kHz, and encodes a 24-bit PCM mono WAV
 * ready for TONE3000's /api/v1/uploads + /api/v1/embeddings endpoints.
 */
export function prepareTone2VecWav(
  audio: DecodedMonoAudio,
  trim?: { startSec: number; endSec: number },
): PreparedTone2VecClip {
  if (audio.durationSec < TONE2VEC_MIN_SECONDS) {
    throw new Error(
      `Audio clip is too short (${audio.durationSec.toFixed(1)} s). Tone2Vec needs at least ${TONE2VEC_MIN_SECONDS} seconds.`,
    )
  }

  const rawStart = Math.max(0, Math.min(trim?.startSec ?? 0, audio.durationSec))
  const rawEnd = Math.max(rawStart, Math.min(trim?.endSec ?? audio.durationSec, audio.durationSec))
  const windowSec = rawEnd - rawStart

  if (windowSec < TONE2VEC_MIN_SECONDS) {
    throw new Error(
      `Selected region is too short (${windowSec.toFixed(1)} s). Select at least ${TONE2VEC_MIN_SECONDS} seconds.`,
    )
  }

  const clampedEnd = windowSec > TONE2VEC_MAX_SECONDS ? rawStart + TONE2VEC_MAX_SECONDS : rawEnd
  const startSample = Math.floor(rawStart * audio.sampleRate)
  const endSample = Math.min(audio.samples.length, Math.ceil(clampedEnd * audio.sampleRate))
  const slice = audio.samples.subarray(startSample, endSample)

  // Quick silence guard before uploading so we fail fast locally.
  let peak = 0
  for (let i = 0; i < slice.length; i++) {
    const abs = Math.abs(slice[i]!)
    if (abs > peak) peak = abs
  }
  if (peak < 1e-4) {
    throw new Error(
      'Selected audio region is silent. Choose a section with audible guitar or bass.',
    )
  }

  const resampled = resampleMono(slice, audio.sampleRate, TONE2VEC_SAMPLE_RATE)
  const blob = encodeWavPcm24(resampled, TONE2VEC_SAMPLE_RATE)
  return {
    blob,
    durationSec: resampled.length / TONE2VEC_SAMPLE_RATE,
    sampleRate: TONE2VEC_SAMPLE_RATE,
    startSec: rawStart,
    endSec: clampedEnd,
  }
}

/**
 * Downsamples mono audio into N normalized peak buckets in [0, 1] for rendering
 * a compact waveform preview in the audio-search trimmer.
 */
export function computeWaveformPeaks(samples: Float32Array, buckets = 96): number[] {
  if (samples.length === 0 || buckets <= 0) return []
  const count = Math.min(buckets, samples.length)
  const peaks = new Array<number>(count).fill(0)
  const step = samples.length / count
  let globalMax = 0
  for (let b = 0; b < count; b++) {
    const lo = Math.floor(b * step)
    const hi = Math.max(lo + 1, Math.floor((b + 1) * step))
    let max = 0
    for (let i = lo; i < hi && i < samples.length; i++) {
      const v = Math.abs(samples[i]!)
      if (v > max) max = v
    }
    peaks[b] = max
    if (max > globalMax) globalMax = max
  }
  if (globalMax > 0) {
    for (let b = 0; b < count; b++) peaks[b] = peaks[b]! / globalMax
  }
  return peaks
}

/**
 * Formats a cosine similarity score in [-1, 1] as a clean percentage label.
 */
export function formatSimilarityPercent(similarity: number): string {
  const pct = Math.round(Math.max(0, Math.min(1, similarity)) * 100)
  return `${pct}%`
}
