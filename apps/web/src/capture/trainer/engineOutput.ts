/**
 * For tests that hold a model's output against the engine's: what the DC blocker on the
 * engine's outputs (5 Hz, `AudioEngine::BlockDc`) leaves of it.
 */
export function atEngineOutput(model: Float32Array, sampleRate = 48000): Float32Array {
  const pull = 1 - Math.exp((-2 * Math.PI * 5) / sampleRate)
  let offset = 0
  return model.map((v) => {
    const out = v - offset
    offset += pull * out
    return out
  })
}
