/**
 * Whether the browser draws WebGL on a real GPU. The hero backdrop is a
 * decoration of ~150k particles: on a software renderer (SwiftShader in CI
 * and headless browsers, llvmpipe in VMs, Windows' Basic Render Driver) it
 * would eat the main thread the page needs, so it is skipped there and the
 * knob turns over the static background.
 *
 * Kept apart from background.ts so callers can check before loading three.js.
 */
const SOFTWARE_RENDERER = /swiftshader|llvmpipe|softpipe|software|basic render driver/i

export function hasHardwareGpu(): boolean {
  if (typeof document === 'undefined') return false
  const probe = document.createElement('canvas')
  // Chromium and Firefox refuse this context on a software renderer.
  const gl = probe.getContext('webgl2', { failIfMajorPerformanceCaveat: true })
  if (!gl) return false
  try {
    const debug = gl.getExtension('WEBGL_debug_renderer_info')
    const name = String(gl.getParameter(debug ? debug.UNMASKED_RENDERER_WEBGL : gl.RENDERER))
    return !SOFTWARE_RENDERER.test(name)
  } finally {
    gl.getExtension('WEBGL_lose_context')?.loseContext()
  }
}
