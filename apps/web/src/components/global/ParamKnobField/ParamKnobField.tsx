import { memo, useCallback, useMemo } from 'react'
import { HardwareKnob, type ContextMenuAnchor } from '@openaxe/ui'
import { knobMapping } from '@/effects/knobTaper'
import type { ParamFieldSchema } from '@/effects/paramSchema'

export type KnobField = Extract<ParamFieldSchema, { control: 'knob' }>

export interface ParamKnobFieldProps {
  field: KnobField
  value: number
  size: number
  /** Inside a titled group, which already says what the knob belongs to. */
  short?: boolean
  /** These two, instead of the field's own. */
  label?: string | undefined
  description?: string | undefined
  highlighted: boolean
  setParam: (key: string, value: number | string) => void
  /** Left out where the param can't be mapped. */
  onOpenMidiMenu?: ((field: KnobField, anchor: ContextMenuAnchor) => void) | undefined
}

/**
 * One param's knob. A memo with stable callbacks, so that turning one knob
 * redraws that knob and not every other one in the panel or dialog: pass
 * `setParam` and `onOpenMidiMenu` without wrapping them.
 */
export const ParamKnobField = memo(function ParamKnobField({
  field,
  value,
  size,
  short = false,
  label = (short && field.shortLabel) || field.label,
  description = field.description,
  highlighted,
  setParam,
  onOpenMidiMenu,
}: ParamKnobFieldProps) {
  // Tapered / detented knobs travel over a position, not the param's unit.
  const mapping = useMemo(() => knobMapping(field), [field])
  const handleChange = useCallback(
    (next: number) => setParam(field.key, mapping.fromKnob(next)),
    [setParam, field.key, mapping],
  )
  const handleContextMenu = useCallback(
    (e: React.MouseEvent<HTMLDivElement>) => {
      e.preventDefault()
      if (field.disabled) return
      onOpenMidiMenu?.(field, { x: e.clientX, y: e.clientY })
    },
    [field, onOpenMidiMenu],
  )

  return (
    <HardwareKnob
      label={label}
      value={mapping.toKnob(value)}
      min={mapping.min}
      max={mapping.max}
      step={mapping.step}
      defaultValue={mapping.defaultValue}
      formatValue={mapping.formatValue}
      size={size}
      description={description}
      {...(field.disabled !== undefined ? { disabled: field.disabled } : {})}
      onChange={handleChange}
      highlighted={highlighted}
      onContextMenu={onOpenMidiMenu && handleContextMenu}
    />
  )
})
