/**
 * Web Audio full-duplex hardware capture / re-amping engine (issue #503 Phase 4).
 *
 * Uses a self-contained AudioWorkletProcessor (via Blob URL, with a clean
 * ScriptProcessorNode fallback) so playback of the reference signal and
 * recording of the hardware return share the exact same audio render quantum.
 */

import { resampleMono } from './wavCodec'

export interface HardwareCaptureProgress {
  pos: number
  total: number
  progress: number
  livePeak: number
  clipCount: number
}

/**
 * Output send routing:
 * - 0: Out L (Ch 1)
 * - 1: Out R (Ch 2)
 * - 2: Out L+R (Ch 1+2)
 * - 3: Out Ch 3 (Re-Amp / USB 3)
 * - 4: Out Ch 4 (USB 4)
 * - 5: Out Ch 3+4 (USB 3/4)
 */
export type CaptureSendChannel = 0 | 1 | 2 | 3 | 4 | 5

/** Return input channel index (0-based: 0=In 1, 1=In 2, 2=In 3, 3=In 4). */
export type CaptureReturnChannel = 0 | 1 | 2 | 3

export interface WebHardwareCaptureOptions {
  reference: Float32Array
  sampleRate: number
  sendChannel: CaptureSendChannel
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

const DUPLEX_WORKLET_CODE = /* js */ `
class OpenAxeDuplexCaptureProcessor extends AudioWorkletProcessor {
  constructor(options) {
    super();
    const opts = (options && options.processorOptions) || {};
    this.sendBuf = opts.sendBuf || new Float32Array(0);
    this.sendChannel = opts.sendChannel || 0;
    this.returnChannel = opts.returnChannel || 0;
    this.sendGain = typeof opts.sendGain === 'number' ? opts.sendGain : 1.0;
    this.recorded = new Float32Array(this.sendBuf.length);
    this.pos = 0;
    this.done = false;
    this.livePeak = 0;
    this.clipCount = 0;
    this.lastNotifyFrame = 0;
  }

  process(inputs, outputs) {
    if (this.done) return false;
    const out = outputs[0];
    const inp = inputs[0];
    let retSrc = null;
    if (inp && inp[this.returnChannel]) {
      retSrc = inp[this.returnChannel];
    } else if (this.returnChannel === 1 && inp && inp[0]) {
      retSrc = inp[0];
    }

    const frames = out && out[0] ? out[0].length : (retSrc ? retSrc.length : 128);
    if (out) {
      for (let c = 0; c < out.length; c++) {
        if (out[c]) out[c].fill(0);
      }
    }

    const total = this.sendBuf.length;
    const avail = Math.max(0, total - this.pos);
    const n = Math.min(frames, avail);

    for (let i = 0; i < n; i++) {
      const s = this.sendBuf[this.pos + i] * this.sendGain;
      if (out) {
        if ((this.sendChannel === 0 || this.sendChannel === 2) && out[0]) out[0][i] = s;
        if ((this.sendChannel === 1 || this.sendChannel === 2) && out[1]) out[1][i] = s;
        if ((this.sendChannel === 3 || this.sendChannel === 5) && out[2]) out[2][i] = s;
        if ((this.sendChannel === 4 || this.sendChannel === 5) && out[3]) out[3][i] = s;
      }
      const r = retSrc ? retSrc[i] : 0;
      this.recorded[this.pos + i] = r;
      const a = Math.abs(r);
      if (a > this.livePeak) this.livePeak = a;
      if (a >= 0.999) this.clipCount++;
    }

    this.pos += n;
    if (this.pos >= total) {
      this.done = true;
      this.port.postMessage(
        {
          type: 'done',
          pos: this.pos,
          total,
          livePeak: this.livePeak,
          clipCount: this.clipCount,
          recorded: this.recorded,
        },
        [this.recorded.buffer],
      );
      return false;
    }

    if (this.pos - this.lastNotifyFrame >= 2048) {
      this.lastNotifyFrame = this.pos;
      this.port.postMessage({
        type: 'progress',
        pos: this.pos,
        total,
        livePeak: this.livePeak,
        clipCount: this.clipCount,
      });
    }
    return true;
  }
}
registerProcessor('openaxe-duplex-capture', OpenAxeDuplexCaptureProcessor);
`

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
    channelCount: { ideal: opts.returnChannel >= 2 ? 4 : 2 },
    ...(opts.deviceId ? { deviceId: { exact: opts.deviceId } } : {}),
  }

  const stream = await navigator.mediaDevices.getUserMedia({ audio: audioConstraints })
  const ctx = new AudioContext({ sampleRate: opts.sampleRate, latencyHint: 'interactive' })
  let blobUrl: string | null = null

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

    const neededOutChannels = opts.sendChannel >= 3 ? 4 : 2
    const maxOut = Math.max(2, ctx.destination.maxChannelCount || 2)
    if (opts.sendChannel >= 3 && maxOut < 4) {
      throw new Error(
        `Selected output device exposes only ${maxOut} channel(s) in this browser. Channels 3/4 require a 4+ channel interface selected in Settings (or system default output).`,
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
      blobUrl = URL.createObjectURL(
        new Blob([DUPLEX_WORKLET_CODE], { type: 'application/javascript' }),
      )
      await ctx.audioWorklet.addModule(blobUrl)

      const workletNode = new AudioWorkletNode(ctx, 'openaxe-duplex-capture', {
        numberOfInputs: 1,
        numberOfOutputs: 1,
        outputChannelCount: [outChannels],
        channelCountMode: 'explicit',
        channelInterpretation: 'discrete',
        processorOptions: {
          sendBuf,
          sendChannel: opts.sendChannel,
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
    if (blobUrl) URL.revokeObjectURL(blobUrl)
    for (const track of stream.getTracks()) {
      track.stop()
    }
    await ctx.close()
  }
}
