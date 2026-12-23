import type { EffectParams } from './Effect'

/**
 * Selects that swap a block's algorithm: the reverb's, and the delay's model. The engine
 * then starts from the new one's defaults, so anything sent before them is lost.
 */
const RESEEDING_KEYS: readonly string[] = ['reverbAlgorithm', 'model']

export function reseeds(key: string): boolean {
  return RESEEDING_KEYS.includes(key)
}

/** A block's params in the order the engine needs them: what resets the others first. */
export function orderedParamEntries(params: EffectParams): Array<[string, EffectParams[string]]> {
  return Object.entries(params).sort(([a], [b]) => Number(reseeds(b)) - Number(reseeds(a)))
}
