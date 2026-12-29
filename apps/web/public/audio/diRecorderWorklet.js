/**
 * Sends the input, mixed to mono, to src/audio/diRecorder.ts in pieces, then null once it
 * has ended. A file of its own: the production CSP blocks worklets from blob URLs.
 */
class OpenAxeDIRecorder extends AudioWorkletProcessor {
  constructor(options) {
    super()
    this.left = options.processorOptions.maxFrames
    this.chunk = new Float32Array(2048)
    this.at = 0
    this.ended = false
    this.port.onmessage = () => this.end()
  }
  send() {
    if (this.at > 0) this.port.postMessage(this.chunk.slice(0, this.at))
    this.at = 0
  }
  end() {
    if (this.ended) return
    this.ended = true
    this.send()
    this.port.postMessage(null)
  }
  process(inputs) {
    if (this.ended) return false
    const input = inputs[0]
    if (input.length === 0) return true
    for (let i = 0; i < input[0].length && this.left > 0; i++, this.left--) {
      let sum = 0
      for (let c = 0; c < input.length; c++) sum += input[c][i]
      this.chunk[this.at++] = sum / input.length
      if (this.at === this.chunk.length) this.send()
    }
    if (this.left === 0) this.end()
    return !this.ended
  }
}
registerProcessor('openaxe-di-recorder', OpenAxeDIRecorder)
