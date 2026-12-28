/**
 * Records the live input as a DI take, while the rig keeps playing. The input is taken
 * before Trim, because playing a take back applies Trim.
 */
import { encodeWavF32 } from '../capture/wavCodec'
import { MAX_DI_SECONDS } from '../diRecordings'
import type { OpenAxeBridge } from '../native/openaxe'
import { base64ToBlob } from '../storage/base64'

export interface DITake {
  wav: Blob
  seconds: number
  /** Highest level in the take, 1 = full scale. */
  peak: number
}

export interface DIRecordingProgress {
  seconds: number
  /** Highest level since the last call. */
  peak: number
}

export interface DIRecorder {
  /** Resolves once the recording ends: by `stop`, or at MAX_DI_SECONDS. Null if nothing came in. */
  done: Promise<DITake | null>
  stop: () => void
}

const modules = new WeakMap<BaseAudioContext, Promise<void>>()

/** A processor name can be registered only once in a context. */
function loadModule(ctx: BaseAudioContext): Promise<void> {
  let loading = modules.get(ctx)
  if (!loading) {
    loading = ctx.audioWorklet.addModule('/audio/diRecorderWorklet.js')
    loading.catch(() => modules.delete(ctx))
    modules.set(ctx, loading)
  }
  return loading
}

/** Joins the pieces of a take into a WAV file. */
export function buildTake(chunks: Float32Array[], sampleRate: number): DITake | null {
  const frames = chunks.reduce((n, c) => n + c.length, 0)
  if (frames === 0) return null
  const samples = new Float32Array(frames)
  let at = 0
  for (const chunk of chunks) {
    samples.set(chunk, at)
    at += chunk.length
  }
  return {
    wav: encodeWavF32(samples, sampleRate),
    seconds: frames / sampleRate,
    peak: peakOf(samples),
  }
}

function peakOf(samples: Float32Array): number {
  let peak = 0
  for (const s of samples) peak = Math.max(peak, Math.abs(s))
  return peak
}

export function recordWebDI(
  ctx: AudioContext,
  input: AudioNode,
  onProgress: (progress: DIRecordingProgress) => void,
): DIRecorder {
  let node: AudioWorkletNode | null = null
  let stopped = false
  let finish = () => {}

  const run = async () => {
    await loadModule(ctx)
    if (stopped) return null
    const chunks: Float32Array[] = []
    let frames = 0
    const recorder = new AudioWorkletNode(ctx, 'openaxe-di-recorder', {
      processorOptions: { maxFrames: Math.round(MAX_DI_SECONDS * ctx.sampleRate) },
    })
    node = recorder
    const ended = new Promise<void>((resolve) => (finish = resolve))
    recorder.port.onmessage = ({ data }: MessageEvent<Float32Array | null>) => {
      if (!data) return finish()
      chunks.push(data)
      frames += data.length
      onProgress({ seconds: frames / ctx.sampleRate, peak: peakOf(data) })
    }
    input.connect(recorder)
    // Its output is silent; a node that leads nowhere may not be run.
    recorder.connect(ctx.destination)
    await ended
    try {
      input.disconnect(recorder)
    } catch {
      // The input changed meanwhile and is disconnected already.
    }
    recorder.disconnect()
    return buildTake(chunks, ctx.sampleRate)
  }

  return {
    done: run(),
    stop: () => {
      if (stopped) return
      stopped = true
      node?.port.postMessage('stop')
      // A context that is closing or suspended doesn't answer: keep what has arrived.
      setTimeout(() => finish(), 300)
    },
  }
}

const POLL_MS = 100

export function recordNativeDI(
  bridge: Pick<OpenAxeBridge, 'capture'>,
  channel: string,
  onProgress: (progress: DIRecordingProgress) => void,
): DIRecorder {
  let stopped = false
  let wake = () => {}

  const run = async () => {
    const started = await bridge.capture({ op: 'diStart', channel })
    if (!started.ok) throw new Error(started.error ?? 'The recording did not start.')
    let peak = 0
    let frames = 0
    const readStatus = async () => {
      const status = await bridge.capture({ op: 'diStatus' })
      frames = status.frames ?? 0
      peak = Math.max(peak, status.livePeak ?? 0)
      onProgress({ seconds: frames / (status.sampleRate || 48000), peak: status.livePeak ?? 0 })
      return status.active === true
    }
    try {
      while (!stopped && (await readStatus())) {
        await new Promise<void>((resolve) => {
          wake = resolve
          setTimeout(resolve, POLL_MS)
        })
      }
      await readStatus()
    } catch (e) {
      await bridge.capture({ op: 'diStop' }).catch(() => {})
      throw e
    }
    const take = await bridge.capture({ op: 'diStop' })
    if (frames === 0) return null
    if (!take.ok || !take.outputWavBase64) {
      throw new Error(take.error ?? 'The recording could not be read.')
    }
    return {
      wav: base64ToBlob(take.outputWavBase64, 'audio/wav'),
      seconds: (take.frames ?? 0) / (take.sampleRate || 48000),
      peak,
    }
  }

  return {
    done: run(),
    stop: () => {
      stopped = true
      wake()
    },
  }
}
