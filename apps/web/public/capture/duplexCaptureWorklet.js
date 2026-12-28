/**
 * Plays the capture reference and records the hardware return in the same
 * render quantum. Loaded by src/capture/hardwareCapture.ts.
 */
class OpenAxeDuplexCaptureProcessor extends AudioWorkletProcessor {
  constructor(options) {
    super()
    const opts = (options && options.processorOptions) || {}
    this.sendBuf = opts.sendBuf || new Float32Array(0)
    this.sendMask = opts.sendMask || 1
    this.returnChannel = opts.returnChannel || 0
    this.sendGain = typeof opts.sendGain === 'number' ? opts.sendGain : 1.0
    this.recorded = new Float32Array(this.sendBuf.length)
    this.pos = 0
    this.done = false
    this.livePeak = 0
    this.clipCount = 0
    this.lastNotifyFrame = 0
  }

  process(inputs, outputs) {
    if (this.done) return false
    const out = outputs[0]
    const inp = inputs[0]
    let retSrc = null
    if (inp && inp[this.returnChannel]) {
      retSrc = inp[this.returnChannel]
    } else if (this.returnChannel === 1 && inp && inp[0]) {
      retSrc = inp[0]
    }

    const frames = out && out[0] ? out[0].length : retSrc ? retSrc.length : 128
    if (out) {
      for (let c = 0; c < out.length; c++) {
        if (out[c]) out[c].fill(0)
      }
    }

    const total = this.sendBuf.length
    const avail = Math.max(0, total - this.pos)
    const n = Math.min(frames, avail)

    for (let i = 0; i < n; i++) {
      const s = this.sendBuf[this.pos + i] * this.sendGain
      if (out) {
        for (let c = 0; c < out.length; c++) {
          if ((this.sendMask >> c) & 1 && out[c]) out[c][i] = s
        }
      }
      const r = retSrc ? retSrc[i] : 0
      this.recorded[this.pos + i] = r
      const a = Math.abs(r)
      if (a > this.livePeak) this.livePeak = a
      if (a >= 0.999) this.clipCount++
    }

    this.pos += n
    if (this.pos >= total) {
      this.done = true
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
      )
      return false
    }

    if (this.pos - this.lastNotifyFrame >= 2048) {
      this.lastNotifyFrame = this.pos
      this.port.postMessage({
        type: 'progress',
        pos: this.pos,
        total,
        livePeak: this.livePeak,
        clipCount: this.clipCount,
      })
    }
    return true
  }
}
registerProcessor('openaxe-duplex-capture', OpenAxeDuplexCaptureProcessor)
