import { describe, expect, it } from 'vitest'
// @ts-expect-error - generated worklet module, no types
import { TREMOLO_PARAMS } from '../../public/wasm-core/generatedParams.js'
import { EFFECT_PARAM_SCHEMAS } from './paramSchema'

const field = (key: string) => EFFECT_PARAM_SCHEMAS.tremolo.find((f) => f.key === key)

describe('tremolo params', () => {
  it('shows Bias and Crossover only where they do something', () => {
    expect(field('bias')?.visible?.({ shape: 'sine' })).toBe(true)
    expect(field('bias')?.visible?.({ shape: 'square' })).toBe(false)
    expect(field('crossover')?.visible?.({ mode: 'harmonic' })).toBe(true)
    expect(field('crossover')?.visible?.({ mode: 'normal' })).toBe(false)
  })

  it('starts them where the sound is the one it always had', () => {
    expect(field('bias')?.defaultValue).toBe(0)
    expect(field('crossover')?.defaultValue).toBe(800)
  })

  // Recorded plugin automation depends on it: params are addressed by index.
  it('keeps the Mix slot it always had', () => {
    expect(TREMOLO_PARAMS.mix).toBe(5)
  })
})
