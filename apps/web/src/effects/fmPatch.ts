/**
 * How an FM Synth's settings reach the engine. Another patch goes out whole, so a
 * note can't start on half of it and what sounds fades on the old one. An edit
 * goes out as the settings it touched, and sounding notes follow it.
 */
import type { EffectParams } from './Effect'
import { FM_PARAM_DEFAULTS, type FmParam } from './fmConfig'
import { FM_SYNTH_CONFIG_FIELDS, synthConfigCode } from './synthConfig'

/** A whole patch as openaxe_set_fm_synth_patch takes it. */
export interface FmPatch {
  fields: number[]
  params: number[]
}

export interface FmPatchPort {
  patch(patch: FmPatch): void
  field(field: number, value: number): void
  param(key: string, value: number): void
}

/** The most settings one edit touches: turning all six operators on or off. */
const MAX_EDIT = 8

const PARAM_KEYS = Object.keys(FM_PARAM_DEFAULTS) as FmParam[]
const FIELDS = Object.entries(FM_SYNTH_CONFIG_FIELDS)

/** What a block's params stand for; anything missing or unusable is at its default. */
export function fmPatchOf(params: EffectParams): FmPatch {
  return {
    fields: FIELDS.map(
      ([key, { defaultValue }]) =>
        (synthConfigCode('fm-synth', key, params[key]) ??
          synthConfigCode('fm-synth', key, defaultValue))!.code,
    ),
    params: PARAM_KEYS.map((key) => {
      const value = params[key]
      return typeof value === 'number' && Number.isFinite(value) ? value : FM_PARAM_DEFAULTS[key]
    }),
  }
}

/** `from`: the params the engine has now, or null when that isn't known. */
export function sendFmPatch(from: EffectParams | null, to: EffectParams, port: FmPatchPort): void {
  const next = fmPatchOf(to)
  if (!from) {
    port.patch(next)
    return
  }
  const last = fmPatchOf(from)
  const fields = next.fields.flatMap((v, i) => (v === last.fields[i] ? [] : [i]))
  const params = next.params.flatMap((v, i) => (v === last.params[i] ? [] : [i]))
  if (fields.length + params.length > MAX_EDIT) {
    port.patch(next)
    return
  }
  for (const i of fields) port.field(i, next.fields[i]!)
  for (const i of params) port.param(PARAM_KEYS[i]!, next.params[i]!)
}
