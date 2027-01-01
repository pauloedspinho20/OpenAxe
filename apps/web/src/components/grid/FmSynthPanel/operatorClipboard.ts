import { defaultBlockParams } from '../../../blockPresets'
import { FM_OPERATORS, type FmOperator } from '../../../effects/fmConfig'
import { getParamSchema } from '../../../effects/paramSchema'
import type { EffectParams } from '../../../engine/blocks/Block'

/** An operator's settings by what follows `op1`, kept so it can go to any block. */
let copied: EffectParams | null = null

const suffixes = () =>
  getParamSchema('fm-synth').flatMap((f) => (f.key.startsWith('op1') ? [f.key.slice(3)] : []))

export const hasOperatorCopy = () => copied !== null

export function copyOperator(op: FmOperator, values: EffectParams): void {
  const all = { ...defaultBlockParams('fm-synth'), ...values }
  copied = Object.fromEntries(suffixes().map((s) => [s, all[`op${op}${s}`]!]))
}

/** The copy as operator `op`'s params. */
export function pasteOperator(op: FmOperator): EffectParams {
  return Object.fromEntries(Object.entries(copied ?? {}).map(([s, v]) => [`op${op}${s}`, v]))
}

export const operatorsOff = (values: EffectParams): ReadonlySet<FmOperator> =>
  new Set(FM_OPERATORS.filter((op) => values[`op${op}On`] === 'off'))
