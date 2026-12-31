import { getParamSchema } from '../effects/paramSchema'
import { tempoDrivenKey } from '../effects/tempoSync'
import type { BlockKind, EffectParams } from '../engine/blocks/Block'
import { isRelayKind } from '../engine/blocks/relays'

const FLOAT_EPSILON = 1e-4

/**
 * Every block kind with tunable schema parameters supports per-block presets,
 * except pure routing blocks (Mixer and Send/Return relays) whose parameters
 * depend on live graph topology or hardware interface channels.
 */
export function supportsBlockPresets(kind: BlockKind): boolean {
  if (kind === 'mixer' || isRelayKind(kind)) return false
  return getParamSchema(kind).length > 0
}

/** Complete default parameter map for `kind` from `paramSchema.ts`. */
export function defaultBlockParams(kind: BlockKind): EffectParams {
  const out: EffectParams = {}
  for (const field of getParamSchema(kind)) {
    out[field.key] = field.defaultValue
  }
  return out
}

/**
 * Resolves a preset's `params` onto the full schema of `kind`, filling any
 * omitted parameter with its schema default and sanitizing ranges/options.
 *
 * Returning the complete schema map is essential because
 * `graphStore.setBlockParams` merges into existing `block.params`: if a preset
 * omitted a key that stayed at default, an earlier non-default value on the
 * live block would otherwise linger.
 */
export function resolveBlockPresetParams(
  kind: BlockKind,
  presetParams: EffectParams,
): EffectParams {
  const out: EffectParams = {}
  for (const field of getParamSchema(kind, presetParams)) {
    const raw = presetParams[field.key]
    if (field.control === 'select') {
      const valid =
        typeof raw === 'string' && field.options.some((o) => o.value === raw)
          ? raw
          : field.defaultValue
      out[field.key] = valid
    } else {
      const num =
        typeof raw === 'number' && Number.isFinite(raw)
          ? Math.min(field.max, Math.max(field.min, raw))
          : field.defaultValue
      // A toggle is only ever off or on.
      out[field.key] = field.control === 'toggle' ? Math.round(num) : num
    }
  }
  return out
}

/**
 * Captures every schema parameter of `kind` from a block's current values,
 * excluding any non-schema instance state.
 */
export function captureBlockPresetParams(
  kind: BlockKind,
  currentValues: EffectParams,
): EffectParams {
  return resolveBlockPresetParams(kind, currentValues)
}

/**
 * Compares two parameter maps across all schema fields of `kind` with float
 * tolerance so float32 / taper rounding never triggers a false dirty state.
 * A time or rate locked to the tempo is skipped: the BPM sets it, not the user.
 */
export function blockParamsEqual(kind: BlockKind, a: EffectParams, b: EffectParams): boolean {
  // Each side falls back to its own defaults: a reverb's depend on its algorithm.
  const schemaB = getParamSchema(kind, b)
  const drivenA = tempoDrivenKey(kind, a)
  const driven = drivenA === tempoDrivenKey(kind, b) ? drivenA : null
  for (const [i, field] of getParamSchema(kind, a).entries()) {
    if (field.key === driven) continue
    const defaultB = schemaB[i]?.defaultValue ?? field.defaultValue
    if (field.control === 'select') {
      const va = typeof a[field.key] === 'string' ? a[field.key] : field.defaultValue
      const vb = typeof b[field.key] === 'string' ? b[field.key] : defaultB
      if (va !== vb) return false
    } else {
      const va =
        typeof a[field.key] === 'number' && Number.isFinite(a[field.key] as number)
          ? (a[field.key] as number)
          : field.defaultValue
      const vb =
        typeof b[field.key] === 'number' && Number.isFinite(b[field.key] as number)
          ? (b[field.key] as number)
          : Number(defaultB)
      if (Math.abs(va - vb) > FLOAT_EPSILON) return false
    }
  }
  return true
}
