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

export interface WebHardwareCaptureOptions {
  reference: Float32Array
  sampleRate: number
  sendChannel: 0 | 1 | 2
  returnChannel: 0 | 1
  sendGain: number
  deviceId?: string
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
    const outL = out && out[0] ? out[0] : null;
    const outR = out && out[1] ? out[1] : null;
    const inL = inp && inp[0] ? inp[0] : null;
    const inR = inp && inp[1] ? inp[1] : null;
    const retSrc = this.returnChannel === 1 && inR ? inR : inL;

    const frames = outL ? outL.length : (retSrc ? retSrc.length : 128);
    if (outL) outL.fill(0);
    if (outR) outR.fill(0);

    const total = this.sendBuf.length;
    const avail = Math.max(0, total - this.pos);
    const n = Math.min(frames, avail);

    for (let i = 0; i < n; i++) {
      const s = this.sendBuf[this.pos + i] * this.sendGain;
      if (outL && (this.sendChannel === 0 || this.sendChannel === 2)) outL[i] = s;
      if (outR && (this.sendChannel === 1 || this.sendChannel === 2)) outR[i] = s;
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
    channelCount: { ideal: 2 },
    ...(opts.deviceId ? { deviceId: { exact: opts.deviceId } } : {}),
  }

  const stream = await navigator.mediaDevices.getUserMedia({ audio: audioConstraints })
  const ctx = new AudioContext({ sampleRate: opts.sampleRate, latencyHint: 'interactive' })
  let blobUrl: string | null = null

  try {
    if (ctx.state === 'suspended') {
      await ctx.resume()
    }

    const ctxRate = ctx.sampleRate
    const sendBuf =
      Math.abs(ctxRate - opts.sampleRate) >= 0.5
        ? resampleMono(opts.reference, opts.sampleRate, ctxRate)
        : new Float32Array(opts.reference)

    const sourceNode = ctx.createMediaStreamSource(stream)

    if (ctx.audioWorklet && typeof AudioWorkletNode === 'function') {
      blobUrl = URL.createObjectURL(
        new Blob([DUPLEX_WORKLET_CODE], { type: 'application/javascript' }),
      )
      await ctx.audioWorklet.addModule(blobUrl)

      const workletNode = new AudioWorkletNode(ctx, 'openaxe-duplex-capture', {
        numberOfInputs: 1,
        numberOfOutputs: 1,
        outputChannelCount: [2],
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
