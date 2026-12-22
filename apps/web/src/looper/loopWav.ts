/**
 * The file a saved loop is (issue #717): stereo, 32-bit float, at the rate it was
 * recorded at. The desktop app and the plugin write the same bytes
 * (packages/shared/src/loop_files.cpp).
 */
export interface LoopAudio {
  /** Interleaved stereo. */
  samples: Float32Array<ArrayBuffer>
  sampleRate: number
}

const HEADER_BYTES = 58
const FLOAT = 3

export function loopToWav({ samples, sampleRate }: LoopAudio): Blob {
  const header = new DataView(new ArrayBuffer(HEADER_BYTES))
  let at = 0
  const text = (s: string) => {
    for (const c of s) header.setUint8(at++, c.charCodeAt(0))
  }
  const u32 = (v: number) => {
    header.setUint32(at, v, true)
    at += 4
  }
  const u16 = (v: number) => {
    header.setUint16(at, v, true)
    at += 2
  }
  text('RIFF')
  u32(HEADER_BYTES - 8 + samples.byteLength)
  text('WAVEfmt ')
  u32(18)
  u16(FLOAT)
  u16(2)
  u32(sampleRate)
  u32(sampleRate * 8)
  u16(8)
  u16(32)
  u16(0)
  text('fact')
  u32(4)
  u32(samples.length / 2)
  text('data')
  u32(samples.byteLength)
  return new Blob([header, samples], { type: 'audio/wav' })
}

/** Reads what loopToWav writes, or null. */
export async function loopFromWav(blob: Blob): Promise<LoopAudio | null> {
  const buffer = await blob.arrayBuffer()
  const view = new DataView(buffer)
  const tag = (at: number) => String.fromCharCode(...new Uint8Array(buffer, at, 4))
  if (buffer.byteLength < 12 || tag(0) !== 'RIFF' || tag(8) !== 'WAVE') return null
  let sampleRate = 0
  for (let at = 12; at + 8 <= buffer.byteLength;) {
    const size = view.getUint32(at + 4, true)
    const body = at + 8
    if (size > buffer.byteLength - body) return null
    if (tag(at) === 'fmt ' && size >= 16) {
      const ours =
        view.getUint16(body, true) === FLOAT &&
        view.getUint16(body + 2, true) === 2 &&
        view.getUint16(body + 14, true) === 32
      sampleRate = ours ? view.getUint32(body + 4, true) : 0
    } else if (tag(at) === 'data') {
      const frames = Math.floor(size / 8)
      if (sampleRate < 1000 || frames === 0) return null
      return { samples: new Float32Array(buffer.slice(body, body + frames * 8)), sampleRate }
    }
    at = body + size + (size & 1)
  }
  return null
}
