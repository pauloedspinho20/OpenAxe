import type { EffectParams } from './Effect'

/**
 * A block's params in the order the engine needs them: the reverb algorithm
 * first. Switching it resets every other reverb param to the new algorithm's
 * defaults, so anything sent before it is lost.
 */
export function orderedParamEntries(params: EffectParams): Array<[string, EffectParams[string]]> {
  return Object.entries(params).sort(
    ([a], [b]) => Number(b === 'reverbAlgorithm') - Number(a === 'reverbAlgorithm'),
  )
}
