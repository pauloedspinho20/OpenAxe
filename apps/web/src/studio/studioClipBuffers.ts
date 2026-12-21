/**
 * In-memory stereo PCM buffer registry for STUDIO clips (Epic #701).
 * Keeps Float32Array audio buffers out of localStorage/Zustand JSON while
 * assigning stable integer core clip IDs for OpenAxeSession.
 */

export interface StereoPcmBuffer {
  coreClipId: number
  sampleRate: number
  left: Float32Array
  right: Float32Array
}

let nextCoreClipId = 100
const buffersByKey = new Map<string, StereoPcmBuffer>()

export function putStudioClipPcm(
  key: string,
  left: Float32Array,
  right: Float32Array,
  sampleRate = 48000,
): StereoPcmBuffer {
  const existing = buffersByKey.get(key)
  const coreClipId = existing?.coreClipId ?? nextCoreClipId++
  const entry: StereoPcmBuffer = { coreClipId, sampleRate, left, right }
  buffersByKey.set(key, entry)
  return entry
}

export function getStudioClipPcm(key: string): StereoPcmBuffer | undefined {
  return buffersByKey.get(key)
}

export function computeWaveformPeaks(samples: Float32Array, bins = 32): number[] {
  if (samples.length === 0 || bins <= 0) return []
  const step = Math.max(1, Math.floor(samples.length / bins))
  const peaks: number[] = []
  for (let b = 0; b < bins; b++) {
    const start = b * step
    const end = Math.min(samples.length, start + step)
    let peak = 0
    for (let i = start; i < end; i++) {
      const a = Math.abs(samples[i]!)
      if (a > peak) peak = a
    }
    peaks.push(Math.min(1, Math.round(peak * 100) / 100))
  }
  return peaks
}

export function concatFloat32(chunks: readonly Float32Array[]): Float32Array {
  let total = 0
  for (const c of chunks) total += c.length
  const out = new Float32Array(total)
  let offset = 0
  for (const c of chunks) {
    out.set(c, offset)
    offset += c.length
  }
  return out
}
