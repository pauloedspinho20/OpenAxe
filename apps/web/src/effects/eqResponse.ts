import { useEffect, useMemo, useState } from 'react'
import type { EffectParams } from '../engine/blocks/Block'
import { ensureWasm, type OpenAxeModule } from '../tuner/openAxeWasm'
import { PARAM_RANGES } from './generatedParamRanges'
import { getParamSchema } from './paramSchema'
import { mapStringParam } from './stringParamMaps'

/** The EQ block's params in core index order. */
export const EQ_PARAM_ORDER: readonly string[] = Object.keys(PARAM_RANGES.eq)

/** An EQ block's values the way core takes them. Anything unset is at its default. */
export function eqParamArray(values: EffectParams): Float32Array {
  const defaults = new Map(getParamSchema('eq', values).map((f) => [f.key, f.defaultValue]))
  return Float32Array.from(EQ_PARAM_ORDER, (key) => {
    const value = values[key] ?? defaults.get(key)
    if (typeof value === 'string') return mapStringParam('eq', key, value) ?? 0
    return typeof value === 'number' ? value : 0
  })
}

/** Response in dB at each frequency, computed by core (`openaxe_eq_response`). */
export function eqResponseDb(
  mod: OpenAxeModule | null,
  values: EffectParams,
  sampleRate: number,
  frequencies: Float32Array,
): Float32Array | null {
  if (typeof mod?._openaxe_eq_response !== 'function') return null
  const params = eqParamArray(values)
  const count = frequencies.length
  const ptr = mod._malloc((params.length + 2 * count) * 4)
  if (!ptr) return null
  try {
    const at = ptr >> 2
    const freqAt = at + params.length
    const outAt = freqAt + count
    mod.HEAPF32.set(params, at)
    mod.HEAPF32.set(frequencies, freqAt)
    const got = mod._openaxe_eq_response(
      ptr,
      params.length,
      sampleRate,
      freqAt * 4,
      outAt * 4,
      count,
    )
    return got === count ? mod.HEAPF32.slice(outAt, outAt + count) : null
  } finally {
    mod._free(ptr)
  }
}

/** The live response for a block's values; null until the engine module has loaded. */
export function useEqResponse(
  values: EffectParams,
  sampleRate: number,
  frequencies: Float32Array,
): Float32Array | null {
  const [mod, setMod] = useState<OpenAxeModule | null>(null)
  useEffect(() => {
    let alive = true
    void ensureWasm().then((m) => {
      if (alive) setMod(m)
    })
    return () => {
      alive = false
    }
  }, [])
  return useMemo(
    () => eqResponseDb(mod, values, sampleRate, frequencies),
    [mod, values, sampleRate, frequencies],
  )
}
