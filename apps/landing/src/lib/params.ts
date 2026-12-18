/**
 * A block's controls as table rows, from the app's own param schema
 * (apps/web/src/effects/paramSchema.ts), so the effects reference can't
 * disagree with the knobs in the app.
 */
import type { BlockKind } from '../../../web/src/engine/blocks/Block'
import { getParamSchema, type ParamFieldSchema } from '../../../web/src/effects/paramSchema'

type Values = Record<string, number | string>

export interface ParamRow {
  key: string
  label: string
  /** "0–100 %", "Room, Hall, Plate", "On / off". */
  range: string
  /** The value a new block starts with, formatted like the app shows it. */
  defaultValue: string
  description?: string
  /** True when the control only appears for some settings of another one. */
  conditional: boolean
}

/** The defaults a freshly placed block of `kind` starts with. */
export function defaultValues(kind: BlockKind): Values {
  const values: Values = {}
  // Twice: a primary select (reverb's algorithm) can swap the schema itself.
  for (let pass = 0; pass < 2; pass++) {
    for (const field of getParamSchema(kind, values)) values[field.key] = field.defaultValue
  }
  return values
}

function optionLabel(field: Extract<ParamFieldSchema, { control: 'select' }>, value: string) {
  return field.options.find((o) => o.value === value)?.label ?? value
}

export function paramRow(field: ParamFieldSchema, values: Values): ParamRow {
  const base = {
    key: field.key,
    label: field.label,
    description: field.description,
    conditional: field.visible ? !field.visible(values) : false,
  }
  switch (field.control) {
    case 'knob':
      return {
        ...base,
        range: `${field.formatValue(field.min)} to ${field.formatValue(field.max)}`,
        defaultValue: field.formatValue(field.defaultValue),
      }
    case 'select':
      return {
        ...base,
        range: field.options.map((o) => o.label).join(', '),
        defaultValue: optionLabel(field, field.defaultValue),
      }
    case 'toggle':
      return {
        ...base,
        range: 'On / off',
        defaultValue: field.defaultValue >= field.max ? 'On' : 'Off',
      }
  }
}

/** Every control of `kind`, in the order the app lists them. */
export function paramRows(kind: BlockKind): ParamRow[] {
  const values = defaultValues(kind)
  return getParamSchema(kind, values).map((field) => paramRow(field, values))
}
