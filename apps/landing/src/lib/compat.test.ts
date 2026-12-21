import { describe, expect, it } from 'vitest'

import { COMPAT_REQUIREMENTS, detectCompat, joinNames, type CompatEnv } from './compat'

class FakeAudioContext {}
class FakeAudioContextWithSink {
  setSinkId() {}
}

const wasm = { compile: () => {}, instantiate: () => {} }

/** A browser with everything the app uses. */
function fullEnv(): CompatEnv {
  return {
    isSecureContext: true,
    AudioContext: FakeAudioContextWithSink,
    AudioWorkletNode: function AudioWorkletNode() {},
    WebAssembly: wasm,
    navigator: {
      mediaDevices: { getUserMedia: () => {} },
      requestMIDIAccess: () => {},
      gpu: {},
    },
  }
}

const statusOf = (env: CompatEnv, id: string, probes = {}) =>
  detectCompat(env, probes).items.find((item) => item.id === id)?.status

describe('detectCompat', () => {
  it('passes a browser with everything', () => {
    const result = detectCompat(fullEnv(), { gpuAdapter: true })
    expect(result.verdict).toBe('all')
    expect(result.headline).toBe('Everything OpenAxe needs is here.')
    expect(result.items.every((item) => item.status === 'yes')).toBe(true)
  })

  it('lists one row per requirement, in order', () => {
    expect(detectCompat({}).items.map((item) => item.id)).toEqual(
      COMPAT_REQUIREMENTS.map((r) => r.id),
    )
  })

  it('fails without AudioWorklet', () => {
    const env = { ...fullEnv(), AudioWorkletNode: undefined }
    const result = detectCompat(env)
    expect(result.verdict).toBe('none')
    expect(result.headline).toMatch(/can’t run the engine/)
  })

  it('fails without WebAssembly', () => {
    expect(detectCompat({ ...fullEnv(), WebAssembly: undefined }).verdict).toBe('none')
  })

  it('accepts the prefixed webkitAudioContext', () => {
    const env = { ...fullEnv(), AudioContext: undefined, webkitAudioContext: FakeAudioContext }
    expect(statusOf(env, 'engine')).toBe('yes')
  })

  it('treats a missing output picker as partial, not missing (Firefox, Safari)', () => {
    const env = { ...fullEnv(), AudioContext: FakeAudioContext }
    expect(statusOf(env, 'output')).toBe('partial')
    expect(detectCompat(env, { gpuAdapter: true }).verdict).toBe('all')
  })

  it('names what is missing (Safari: no Web MIDI)', () => {
    const env = fullEnv()
    env.navigator = { ...env.navigator, requestMIDIAccess: undefined }
    const result = detectCompat(env, { gpuAdapter: true })
    expect(result.verdict).toBe('partial')
    expect(result.headline).toBe('OpenAxe will run, without MIDI.')
  })

  it('joins several missing names', () => {
    const env: CompatEnv = { ...fullEnv(), navigator: {} }
    const result = detectCompat(env)
    expect(result.headline).toBe('OpenAxe will run, without live input, MIDI and visuals.')
  })

  it('falls back to WebGL 2 for visuals without WebGPU', () => {
    const env: CompatEnv = { ...fullEnv(), navigator: { ...fullEnv().navigator, gpu: undefined } }
    expect(statusOf(env, 'gpu', { webgl2: true })).toBe('partial')
    expect(statusOf(env, 'gpu', { webgl2: false })).toBe('no')
  })

  it('trusts the adapter over navigator.gpu', () => {
    expect(statusOf(fullEnv(), 'gpu', { gpuAdapter: false, webgl2: true })).toBe('partial')
    expect(statusOf(fullEnv(), 'gpu')).toBe('yes')
  })

  it('reports an insecure page', () => {
    expect(detectCompat({ isSecureContext: false }).secure).toBe(false)
    expect(detectCompat({}).secure).toBe(true)
  })
})

describe('joinNames', () => {
  it('reads like a sentence', () => {
    expect(joinNames([])).toBe('')
    expect(joinNames(['a'])).toBe('a')
    expect(joinNames(['a', 'b'])).toBe('a and b')
    expect(joinNames(['a', 'b', 'c'])).toBe('a, b and c')
  })
})
