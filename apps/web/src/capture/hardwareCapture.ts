/**
 * Web Audio full-duplex hardware capture / re-amping engine (issue #503 Phase 4).
 *
 * Uses an AudioWorkletProcessor (public/capture/duplexCaptureWorklet.js) so
 * playback of the reference signal and recording of the hardware return share
 * the exact same audio render quantum.
 */

import { resampleMono } from './wavCodec'
import { highestMaskChannel } from '../state/channelRouting'
import { readMaxOutputChannels } from '../hooks/destinationChannels'

export interface HardwareCaptureProgress {
  pos: number
  total: number
  progress: number
  livePeak: number
  clipCount: number
}

/** Bitmask of 0-based output channels that receive the reference (bit 0 = Out 1). */
export type CaptureSendMask = number

/** 0-based return input channel (0 = In 1 ... 15 = In 16). */
export type CaptureReturnChannel = number

export interface WebHardwareCaptureOptions {
  reference: Float32Array
  sampleRate: number
  sendMask: CaptureSendMask
  returnChannel: CaptureReturnChannel
  sendGain: number
  deviceId?: string
  outputDeviceId?: string
  signal?: AbortSignal
  onProgress?: (progress: HardwareCaptureProgress) => void
}

export interface WebHardwareCaptureResult {
  input: Float32Array
  output: Float32Array
  sampleRate: number
  peak: number
  clipCount: number
}

/**
 * Generate a 0.7 s multi-tone safety probe signal with lead/tail silence
 * margins so round-trip hardware latencies up to ~200 ms are captured cleanly
 * even though `GenerateReferenceSweep` requires >= 1.2 s for calibration bursts.
 */
export function generateProbeTone(sampleRate = 48000, durationSec = 0.7): Float32Array {
  const total = Math.max(1, Math.round(sampleRate * durationSec))
  const buf = new Float32Array(total)
  const lead = Math.min(total, Math.round(sampleRate * 0.05))
  const tail = Math.min(total - lead, Math.round(sampleRate * 0.2))
  const active = total - lead - tail
  if (active <= 16) return buf

  const twoPi = 2 * Math.PI
  let maxAbs = 0
  for (let i = 0; i < active; i++) {
    const t = i / sampleRate
    const win = 0.5 * (1 - Math.cos((twoPi * i) / (active - 1)))
    const raw =
      win *
      (0.45 * Math.sin(twoPi * 220 * t) +
        0.35 * Math.sin(twoPi * 440 * t) +
        0.2 * Math.sin(twoPi * 880 * t))
    buf[lead + i] = raw
    const a = Math.abs(raw)
    if (a > maxAbs) maxAbs = a
  }
  if (maxAbs > 1e-6) {
    const scale = 0.9 / maxAbs
    for (let i = lead; i < lead + active; i++) {
      buf[i] = buf[i]! * scale
    }
  }
  return buf
}

/** Send gain of the first, quiet probe pass (-24 dBFS): catches feedback loops safely. */
export const SAFETY_PROBE_GAIN = 0.063

/** Return peak (linear) at the capture send level above which we call it hot: -1 dBFS. */
const LEVEL_PROBE_HOT_PEAK = 0.891
/** Return peak (linear) at the capture send level below which we suggest more gain: -30 dBFS. */
const LEVEL_PROBE_LOW_PEAK = 0.0316

export type ProbeStatus = 'safe' | 'silent' | 'hot' | 'low'

export interface ProbeVerdict {
  status: ProbeStatus
  message: string
}

export function sendDbToGain(db: number): number {
  return Math.pow(10, db / 20)
}

function peakToDbLabel(amp: number): string {
  if (amp <= 1e-5) return '-100.0 dBFS'
  return `${(20 * Math.log10(amp)).toFixed(1)} dBFS`
}

/**
 * Judges the quiet (-24 dBFS) safety pass. Returns a verdict that should stop
 * the probe (feedback or no signal), or null when it is safe to play the
 * second pass at the real capture level.
 */
export function evaluateSafetyProbe(peak: number, clips: number): ProbeVerdict | null {
  if (clips > 0 || peak >= 0.7) {
    return {
      status: 'hot',
      message: `Return is already hot at -24 dBFS send (${peakToDbLabel(peak)}). Check for an acoustic/routing feedback loop before recording.`,
    }
  }
  if (peak < 0.001) {
    return {
      status: 'silent',
      message: `Very low return (${peakToDbLabel(peak)}). Verify cable routing from send output to amp/pedal and back to the return input, and that the return channel exists on this interface.`,
    }
  }
  return null
}

/**
 * Judges the second probe pass, played at the same send level the sweep will
 * use, so the verdict predicts the real recording (an amp's response to a
 * -24 dB probe says little about its peak at full send).
 */
export function evaluateLevelProbe(peak: number, clips: number, sendDb: number): ProbeVerdict {
  const at = `at ${sendDb} dB send`
  if (clips > 0 || peak >= LEVEL_PROBE_HOT_PEAK) {
    return {
      status: 'hot',
      message: `Return peaks at ${peakToDbLabel(peak)} ${at}${clips > 0 ? ` with ${clips} clipped samples` : ''}. Lower the send level or the interface input gain, then probe again.`,
    }
  }
  if (peak < LEVEL_PROBE_LOW_PEAK) {
    return {
      status: 'low',
      message: `Return only reaches ${peakToDbLabel(peak)} ${at}. Raise the interface input gain for a cleaner capture (the sweep will still record).`,
    }
  }
  return {
    status: 'safe',
    message: `Loop verified: return peaks at ${peakToDbLabel(peak)} ${at}, with headroom. Ready to record the sweep.`,
  }
}

/** Served from public/: the app's CSP refuses worklets loaded from a blob: URL. */
const DUPLEX_WORKLET_URL = '/capture/duplexCaptureWorklet.js'

export async function runWebHardwareCapture(
  opts: WebHardwareCaptureOptions,
): Promise<WebHardwareCaptureResult> {
  if (
    typeof navigator === 'undefined' ||
    !navigator.mediaDevices ||
    typeof navigator.mediaDevices.getUserMedia !== 'function'
  ) {
    throw new Error('Browser microphone/line input API is unavailable')
  }
  if (typeof AudioContext !== 'function') {
    throw new Error('Web Audio AudioContext is unavailable')
  }
  if (opts.signal?.aborted) {
    throw new DOMException('Capture cancelled', 'AbortError')
  }

  const audioConstraints: MediaTrackConstraints = {
    echoCancellation: false,
    noiseSuppression: false,
    autoGainControl: false,
    channelCount: { ideal: Math.max(2, opts.returnChannel + 1) },
    ...(opts.deviceId ? { deviceId: { exact: opts.deviceId } } : {}),
  }

  const stream = await navigator.mediaDevices.getUserMedia({ audio: audioConstraints })
  const ctx = new AudioContext({ sampleRate: opts.sampleRate, latencyHint: 'interactive' })

  try {
    if (
      opts.outputDeviceId &&
      opts.outputDeviceId !== 'default' &&
      'setSinkId' in ctx &&
      typeof (ctx as AudioContext & { setSinkId?: (id: string) => Promise<void> }).setSinkId ===
        'function'
    ) {
      await (ctx as AudioContext & { setSinkId: (id: string) => Promise<void> }).setSinkId(
        opts.outputDeviceId,
      )
    }

    if (ctx.state === 'suspended') {
      await ctx.resume()
    }

    const neededOutChannels = Math.max(2, highestMaskChannel(opts.sendMask) + 1)
    const maxOut = Math.max(2, readMaxOutputChannels(ctx))
    if (neededOutChannels > maxOut) {
      throw new Error(
        `Selected output device exposes only ${maxOut} channel(s) in this browser. Output channel ${neededOutChannels} requires a larger interface selected in Settings (or system default output).`,
      )
    }
    const outChannels = Math.min(maxOut, neededOutChannels)
    ctx.destination.channelCount = outChannels
    ctx.destination.channelCountMode = 'explicit'
    ctx.destination.channelInterpretation = 'discrete'

    const ctxRate = ctx.sampleRate
    const sendBuf =
      Math.abs(ctxRate - opts.sampleRate) >= 0.5
        ? resampleMono(opts.reference, opts.sampleRate, ctxRate)
        : new Float32Array(opts.reference)

    const sourceNode = ctx.createMediaStreamSource(stream)
    sourceNode.channelInterpretation = 'discrete'

    if (ctx.audioWorklet && typeof AudioWorkletNode === 'function') {
      try {
        await ctx.audioWorklet.addModule(DUPLEX_WORKLET_URL)
      } catch {
        // The browser rejects with an AbortError, which the panel takes for the user's Abort.
        throw new Error('The capture recorder could not be loaded. Reload the page and try again.')
      }

      const workletNode = new AudioWorkletNode(ctx, 'openaxe-duplex-capture', {
        numberOfInputs: 1,
        numberOfOutputs: 1,
        outputChannelCount: [outChannels],
        channelCountMode: 'explicit',
        channelInterpretation: 'discrete',
        processorOptions: {
          sendBuf,
          sendMask: opts.sendMask,
          returnChannel: opts.returnChannel,
          sendGain: opts.sendGain,
        },
      })

      const recorded = await new Promise<Float32Array>((resolve, reject) => {
        const onAbort = () => {
          reject(new DOMException('Capture cancelled', 'AbortError'))
        }
        opts.signal?.addEventListener('abort', onAbort, { once: true })

        workletNode.port.onmessage = (e: MessageEvent<Record<string, unknown>>) => {
          const msg = e.data
          if (msg.type === 'progress') {
            const pos = Number(msg.pos ?? 0)
            const total = Math.max(1, Number(msg.total ?? sendBuf.length))
            opts.onProgress?.({
              pos,
              total,
              progress: pos / total,
              livePeak: Number(msg.livePeak ?? 0),
              clipCount: Number(msg.clipCount ?? 0),
            })
          } else if (msg.type === 'done') {
            opts.signal?.removeEventListener('abort', onAbort)
            const total = Math.max(1, Number(msg.total ?? sendBuf.length))
            opts.onProgress?.({
              pos: total,
              total,
              progress: 1,
              livePeak: Number(msg.livePeak ?? 0),
              clipCount: Number(msg.clipCount ?? 0),
            })
            resolve(msg.recorded as Float32Array)
          }
        }

        sourceNode.connect(workletNode)
        workletNode.connect(ctx.destination)
      })

      sourceNode.disconnect()
      workletNode.disconnect()

      const finalIn =
        Math.abs(ctxRate - opts.sampleRate) >= 0.5
          ? resampleMono(sendBuf, ctxRate, opts.sampleRate)
          : sendBuf
      const finalOut =
        Math.abs(ctxRate - opts.sampleRate) >= 0.5
          ? resampleMono(recorded, ctxRate, opts.sampleRate)
          : recorded

      let peak = 0
      let clipCount = 0
      for (let i = 0; i < finalOut.length; i++) {
        const a = Math.abs(finalOut[i]!)
        if (a > peak) peak = a
        if (a >= 0.999) clipCount++
      }
      return { input: finalIn, output: finalOut, sampleRate: opts.sampleRate, peak, clipCount }
    }

    throw new Error('AudioWorklet is required for sample-locked duplex capture in this browser')
  } finally {
    for (const track of stream.getTracks()) {
      track.stop()
    }
    await ctx.close()
  }
}
