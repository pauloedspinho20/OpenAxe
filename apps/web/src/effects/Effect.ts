/** A serializable snapshot of one effect's tunable parameters, for presets. */
export type EffectParams = Record<string, number | string | boolean>

/**
 * Stable machine-readable identifiers for each effect kind - distinct from
 * `name` (a display label, which can vary). Presets store `kind`, never
 * `name`, so renaming a display label never breaks saved presets.
 */
export type EffectKind =
  | 'noise-gate'
  | 'compressor'
  | 'eq'
  | 'chorus'
  | 'flanger'
  | 'phaser'
  | 'multiband-compressor'
  | 'tremolo'
  | 'delay'
  | 'reverb'
  | 'ring-mod'
  | 'filter'
  | 'pitch-shifter'
  | 'granular-delay'
  | 'rotary'
