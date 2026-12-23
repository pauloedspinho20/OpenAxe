/** The smallest module that uses a WASM SIMD instruction. */
const SIMD_PROBE = new Uint8Array([
  0, 97, 115, 109, 1, 0, 0, 0, 1, 5, 1, 96, 0, 1, 123, 3, 2, 1, 0, 10, 10, 1, 8, 0, 65, 0, 253, 15,
  253, 98, 11,
])

/** The audio engine is built with WASM SIMD (issue #726). */
export function supportsWasmSimd(): boolean {
  return WebAssembly.validate(SIMD_PROBE)
}

/** What to tell the player when the engine did not compile. */
export function engineCompileError(cause: unknown): Error {
  if (!supportsWasmSimd()) {
    return new Error(
      'This browser is too old to run the audio engine. Update it, or use a recent Chrome, Edge, Firefox or Safari (16.4 or later).',
      { cause },
    )
  }
  return cause instanceof Error ? cause : new Error(String(cause))
}
