import { afterEach, describe, expect, it, vi } from 'vitest'

import { hasHardwareGpu } from './gpu'

const DEBUG = { UNMASKED_RENDERER_WEBGL: 0x9246 }

function fakeContext(renderer: string | null) {
  const loseContext = vi.fn()
  const gl =
    renderer === null
      ? null
      : {
          RENDERER: 0x1f01,
          getExtension: (name: string) =>
            name === 'WEBGL_debug_renderer_info'
              ? DEBUG
              : name === 'WEBGL_lose_context'
                ? { loseContext }
                : null,
          getParameter: () => renderer,
        }
  // getContext's overloads don't type a hand-made WebGL2 stand-in.
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(gl as never)
  return loseContext
}

describe('hasHardwareGpu', () => {
  afterEach(() => vi.restoreAllMocks())

  it('accepts a real GPU and frees the probe context', () => {
    const loseContext = fakeContext(
      'ANGLE (Apple, ANGLE Metal Renderer: Apple M2, Unspecified Version)',
    )
    expect(hasHardwareGpu()).toBe(true)
    expect(loseContext).toHaveBeenCalled()
  })

  it.each([
    'ANGLE (Google, Vulkan 1.3.0 (SwiftShader Device (Subzero)), SwiftShader driver)',
    'llvmpipe (LLVM 15.0.7, 256 bits)',
    'ANGLE (Microsoft, Microsoft Basic Render Driver Direct3D11 vs_5_0 ps_5_0)',
  ])('rejects the software renderer %s', (name) => {
    fakeContext(name)
    expect(hasHardwareGpu()).toBe(false)
  })

  it('rejects a browser that refuses a context without a major performance caveat', () => {
    fakeContext(null)
    expect(hasHardwareGpu()).toBe(false)
  })
})
