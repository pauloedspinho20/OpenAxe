export interface DecodedWav {
  samples: Float32Array
  sampleRate: number
  sourceChannels: number
}

const FORMAT_PCM = 0x0001
const FORMAT_FLOAT = 0x0003
const FORMAT_EXTENSIBLE = 0xfffe
const LANCZOS_A = 8

function readTag(view: DataView, offset: number): string {
  return String.fromCharCode(
    view.getUint8(offset),
    view.getUint8(offset + 1),
    view.getUint8(offset + 2),
    view.getUint8(offset + 3),
  )
}

function readSample(view: DataView, offset: number, bitsPerSample: number, format: number): number {
  if (format === FORMAT_FLOAT) {
    if (bitsPerSample === 32) return view.getFloat32(offset, true)
    if (bitsPerSample === 64) return view.getFloat64(offset, true)
    return 0
  }
  switch (bitsPerSample) {
    case 8:
      return (view.getUint8(offset) - 128) / 128
    case 16:
      return view.getInt16(offset, true) / 32768
    case 24: {
      const b0 = view.getUint8(offset)
      const b1 = view.getUint8(offset + 1)
      const b2 = view.getUint8(offset + 2)
      let val = b0 | (b1 << 8) | (b2 << 16)
      if (val & 0x800000) val |= ~0xffffff
      return val / 8388608
    }
    case 32:
      return view.getInt32(offset, true) / 2147483648
    default:
      return 0
  }
}

/**
 * Decodes a RIFF/WAVE buffer into mono Float32 samples (averaging multi-channel audio).
 * Supports 8/16/24/32-bit PCM, 32/64-bit IEEE float, and WAVE_FORMAT_EXTENSIBLE.
 */
export function decodeWavFile(buffer: ArrayBuffer): DecodedWav {
  if (buffer.byteLength < 12) {
    throw new Error('WAV file is too short')
  }
  const view = new DataView(buffer)
  if (readTag(view, 0) !== 'RIFF' || readTag(view, 8) !== 'WAVE') {
    throw new Error('Not a valid RIFF/WAVE file')
  }

  let format = 0
  let channels = 0
  let sampleRate = 0
  let bitsPerSample = 0
  let dataOffset = -1
  let dataSize = 0

  let offset = 12
  while (offset + 8 <= buffer.byteLength) {
    const id = readTag(view, offset)
    const chunkSize = view.getUint32(offset + 4, true)
    const body = offset + 8
    const available = Math.min(chunkSize, buffer.byteLength - body)

    if (id === 'fmt ' && available >= 16) {
      format = view.getUint16(body, true)
      channels = view.getUint16(body + 2, true)
      sampleRate = view.getUint32(body + 4, true)
      bitsPerSample = view.getUint16(body + 14, true)
      if (format === FORMAT_EXTENSIBLE && available >= 40) {
        format = view.getUint16(body + 24, true)
      }
    } else if (id === 'data') {
      dataOffset = body
      dataSize = available
    }

    const padded = chunkSize + (chunkSize & 1)
    const next = body + padded
    if (next <= offset || next > buffer.byteLength) break
    offset = next
  }

  if (dataOffset < 0 || dataSize <= 0 || channels <= 0 || sampleRate <= 0) {
    throw new Error('WAV file is missing valid fmt/data chunks')
  }
  if (format !== FORMAT_PCM && format !== FORMAT_FLOAT) {
    throw new Error(`Unsupported WAV format code: 0x${format.toString(16)}`)
  }
  if (
    (format === FORMAT_PCM && ![8, 16, 24, 32].includes(bitsPerSample)) ||
    (format === FORMAT_FLOAT && ![32, 64].includes(bitsPerSample))
  ) {
    throw new Error(`Unsupported WAV bit depth: ${bitsPerSample}-bit`)
  }

  const bytesPerSample = bitsPerSample / 8
  const frameStride = channels * bytesPerSample
  const frameCount = Math.floor(dataSize / frameStride)
  const samples = new Float32Array(frameCount)
  const invChannels = 1 / channels

  for (let f = 0; f < frameCount; f++) {
    const frameBase = dataOffset + f * frameStride
    let sum = 0
    for (let ch = 0; ch < channels; ch++) {
      sum += readSample(view, frameBase + ch * bytesPerSample, bitsPerSample, format)
    }
    samples[f] = sum * invChannels
  }

  return { samples, sampleRate, sourceChannels: channels }
}

function lanczosKernel(x: number): number {
  if (x === 0) return 1
  if (Math.abs(x) >= LANCZOS_A) return 0
  const piX = Math.PI * x
  return (Math.sin(piX) / piX) * (Math.sin(piX / LANCZOS_A) / (piX / LANCZOS_A))
}

/**
 * Windowed-sinc (Lanczos-8) mono resampler matching `packages/core/src/dsp/wav.cpp`.
 */
export function resampleMono(
  samples: Float32Array,
  sourceRate: number,
  targetRate: number,
): Float32Array {
  if (
    sourceRate <= 0 ||
    targetRate <= 0 ||
    Math.abs(sourceRate - targetRate) < 0.5 ||
    samples.length === 0
  ) {
    return samples
  }

  const ratio = sourceRate / targetRate
  const outLen = Math.max(1, Math.round((samples.length * targetRate) / sourceRate))
  const out = new Float32Array(outLen)
  const filterScale = ratio > 1 ? 1 / ratio : 1

  for (let i = 0; i < outLen; i++) {
    const srcPos = i * ratio
    const center = Math.floor(srcPos)
    const span = Math.ceil(LANCZOS_A / filterScale)
    const lo = Math.max(0, center - span)
    const hi = Math.min(samples.length - 1, center + span)

    let acc = 0
    let norm = 0
    for (let j = lo; j <= hi; j++) {
      const w = lanczosKernel((srcPos - j) * filterScale)
      acc += samples[j]! * w
      norm += w
    }
    out[i] = norm !== 0 ? acc / norm : 0
  }

  return out
}

/**
 * Encodes mono Float32 samples into a 32-bit IEEE float RIFF/WAVE Blob.
 */
export function encodeWavF32(samples: Float32Array, sampleRate: number): Blob {
  const sr = Math.max(1, Math.round(sampleRate))
  const dataBytes = samples.length * 4
  const buffer = new ArrayBuffer(44 + dataBytes)
  const view = new DataView(buffer)

  const writeStr = (off: number, s: string) => {
    for (let i = 0; i < 4; i++) view.setUint8(off + i, s.charCodeAt(i))
  }

  writeStr(0, 'RIFF')
  view.setUint32(4, 36 + dataBytes, true)
  writeStr(8, 'WAVE')
  writeStr(12, 'fmt ')
  view.setUint32(16, 16, true)
  view.setUint16(20, FORMAT_FLOAT, true)
  view.setUint16(22, 1, true)
  view.setUint32(24, sr, true)
  view.setUint32(28, sr * 4, true)
  view.setUint16(32, 4, true)
  view.setUint16(34, 32, true)
  writeStr(36, 'data')
  view.setUint32(40, dataBytes, true)

  const f32 = new Float32Array(buffer, 44, samples.length)
  f32.set(samples)

  return new Blob([buffer], { type: 'audio/wav' })
}

/**
 * Encodes mono Float32 samples into a 24-bit signed little-endian PCM RIFF/WAVE Blob.
 * Used by Tone3000 Tone2Vec audio uploads (mono, 48 kHz, 24-bit PCM WAV).
 */
export function encodeWavPcm24(samples: Float32Array, sampleRate: number): Blob {
  const sr = Math.max(1, Math.round(sampleRate))
  const bytesPerSample = 3
  const dataBytes = samples.length * bytesPerSample
  const buffer = new ArrayBuffer(44 + dataBytes)
  const view = new DataView(buffer)

  const writeStr = (off: number, s: string) => {
    for (let i = 0; i < 4; i++) view.setUint8(off + i, s.charCodeAt(i))
  }

  writeStr(0, 'RIFF')
  view.setUint32(4, 36 + dataBytes, true)
  writeStr(8, 'WAVE')
  writeStr(12, 'fmt ')
  view.setUint32(16, 16, true)
  view.setUint16(20, FORMAT_PCM, true)
  view.setUint16(22, 1, true)
  view.setUint32(24, sr, true)
  view.setUint32(28, sr * bytesPerSample, true)
  view.setUint16(32, bytesPerSample, true)
  view.setUint16(34, 24, true)
  writeStr(36, 'data')
  view.setUint32(40, dataBytes, true)

  const bytes = new Uint8Array(buffer, 44, dataBytes)
  for (let i = 0; i < samples.length; i++) {
    const clamped = Math.max(-1, Math.min(1, samples[i]!))
    const scaled = clamped < 0 ? Math.round(clamped * 8388608) : Math.round(clamped * 8388607)
    const int24 = Math.max(-8388608, Math.min(8388607, scaled))
    const off = i * 3
    bytes[off] = int24 & 0xff
    bytes[off + 1] = (int24 >> 8) & 0xff
    bytes[off + 2] = (int24 >> 16) & 0xff
  }

  return new Blob([buffer], { type: 'audio/wav' })
}
