/**
 * Short builders for a scene's `definition.ts`, and a typed reader for the
 * values a scene gets back each frame. No three.js here: definitions load with
 * the view, before any scene is opened.
 */
import type {
  ActionParam,
  BooleanParam,
  ColorParam,
  Modulation,
  NumberParam,
  ParamValues,
  SceneParam,
  SelectParam,
} from './types'

type Extra<P, K extends keyof P> = Partial<Pick<P, K>>

/** Param builders for one panel section. */
export function paramGroup(group: string) {
  return {
    number: (
      key: string,
      label: string,
      [min, max, step]: readonly [number, number, number],
      def: number,
      extra: Extra<NumberParam, 'unit' | 'wrap' | 'rebuild' | 'description'> = {},
    ): NumberParam => ({
      type: 'number',
      group,
      key,
      label,
      min,
      max,
      step,
      default: def,
      ...extra,
    }),
    color: (
      key: string,
      label: string,
      def: string,
      extra: Extra<ColorParam, 'description'> = {},
    ): ColorParam => ({ type: 'color', group, key, label, default: def, ...extra }),
    toggle: (
      key: string,
      label: string,
      def: boolean,
      extra: Extra<BooleanParam, 'rebuild' | 'description'> = {},
    ): BooleanParam => ({ type: 'boolean', group, key, label, default: def, ...extra }),
    select: (
      key: string,
      label: string,
      options: SelectParam['options'],
      def: string,
      extra: Extra<SelectParam, 'rebuild' | 'description'> = {},
    ): SelectParam => ({ type: 'select', group, key, label, options, default: def, ...extra }),
    action: (
      key: string,
      label: string,
      extra: Extra<ActionParam, 'description'> = {},
    ): ActionParam => ({ type: 'action', group, key, label, ...extra }),
  }
}

/** Options whose value is also their label. */
export const namedOptions = (names: readonly string[]): SelectParam['options'] =>
  names.map((n) => ({ value: n, label: n }))

export const route = (
  id: string,
  param: string,
  source: Modulation['source'],
  amount: number,
  curve: Modulation['curve'] = 'linear',
  attack = 0,
  release = 0,
): Modulation => ({ id, param, source, amount, curve, attack, release, enabled: true })

/** Reads modulated values, falling back to the definition's default. */
export class ParamReader {
  private readonly defaults = new Map<string, unknown>()
  private values: Readonly<ParamValues> = {}

  constructor(params: readonly SceneParam[], values: Readonly<ParamValues>) {
    for (const p of params) if (p.type !== 'action') this.defaults.set(p.key, p.default)
    this.values = values
  }

  set(values: Readonly<ParamValues>) {
    this.values = values
  }

  num(key: string): number {
    const v = this.values[key]
    return typeof v === 'number' && Number.isFinite(v) ? v : Number(this.defaults.get(key) ?? 0)
  }

  str(key: string): string {
    const v = this.values[key]
    return typeof v === 'string' ? v : String(this.defaults.get(key) ?? '')
  }

  bool(key: string): boolean {
    const v = this.values[key]
    return typeof v === 'boolean' ? v : this.defaults.get(key) === true
  }
}
