import { afterEach, describe, expect, it, vi } from 'vitest'
import { engineCompileError, supportsWasmSimd } from './wasmSimd'

afterEach(() => vi.restoreAllMocks())

describe('wasmSimd', () => {
  it('probes with a module a SIMD engine accepts', () => {
    expect(supportsWasmSimd()).toBe(true)
  })

  it('asks for a newer browser when SIMD is what is missing', () => {
    vi.spyOn(WebAssembly, 'validate').mockReturnValue(false)
    const cause = new Error('invalid opcode 0xfd')
    const error = engineCompileError(cause)
    expect(error.message).toMatch(/too old/)
    expect(error.cause).toBe(cause)
  })

  it('leaves any other compile error alone', () => {
    const cause = new Error('unexpected end')
    expect(engineCompileError(cause)).toBe(cause)
  })
})
