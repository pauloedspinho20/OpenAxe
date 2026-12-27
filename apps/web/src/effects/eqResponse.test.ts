import { describe, expect, it, vi } from 'vitest'
import type { OpenAxeModule } from '../tuner/openAxeWasm'
import { EQ_PARAM_ORDER, eqParamArray, eqResponseDb } from './eqResponse'
// @ts-expect-error - generated worklet module, no types
import { EQ_PARAMS } from '../../public/wasm-core/generatedParams.js'

describe('eqResponse', () => {
  it('lists the params in the order core indexes them', () => {
    const indices = EQ_PARAMS as Record<string, number>
    EQ_PARAM_ORDER.forEach((key, i) => expect(indices[key], key).toBe(i))
    expect(EQ_PARAM_ORDER).toHaveLength(Object.keys(indices).length)
    // Hosts store automation by index, so Mix may never move.
    expect(EQ_PARAM_ORDER.indexOf('mix')).toBe(25)
  })

  it('fills unset params with their defaults and encodes the named choices', () => {
    const at = (values: Parameters<typeof eqParamArray>[0], key: string) =>
      eqParamArray(values)[EQ_PARAM_ORDER.indexOf(key)]
    expect(at({}, 'band1_frequency')).toBe(500)
    expect(at({}, 'high_cut')).toBe(20000)
    expect(at({}, 'mix')).toBe(1)
    expect(at({ band1_gain: -4 }, 'band1_gain')).toBe(-4)
    expect(at({}, 'mode')).toBe(0)
    expect(at({ mode: 'graphic' }, 'mode')).toBe(1)
    expect(at({}, 'low_slope')).toBe(0)
    expect(at({ low_slope: '24' }, 'low_slope')).toBe(1)
    expect(at({ band1_type: 'notch' }, 'band1_type')).toBe(3)
    expect(at({ band2_type: 'low-shelf' }, 'band2_type')).toBe(1)
  })

  it('reads the curve back out of the engine and frees its memory', () => {
    const free = vi.fn()
    const heap = new Float32Array(256)
    const mod = {
      HEAPF32: heap,
      _malloc: () => 16,
      _free: free,
      _openaxe_eq_response: (_p: number, _n: number, rate: number, f: number, o: number) => {
        for (let i = 0; i < 2; i++) heap[(o >> 2) + i] = heap[(f >> 2) + i]! / rate
        return 2
      },
    } as unknown as OpenAxeModule
    expect(eqResponseDb(mod, {}, 1000, new Float32Array([500, 1000]))).toEqual(
      new Float32Array([0.5, 1]),
    )
    expect(free).toHaveBeenCalledWith(16)
    expect(eqResponseDb(null, {}, 48000, new Float32Array([100]))).toBeNull()
  })
})
