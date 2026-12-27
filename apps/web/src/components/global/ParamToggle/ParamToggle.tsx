import type { MouseEvent } from 'react'
import { HardwareButton, type HardwareButtonProps } from '@openaxe/ui'
import type { ToggleField } from '@/effects/paramSchema'
import styles from './ParamToggle.module.css'

interface ParamToggleProps {
  field: ToggleField
  value: number
  /** Armed for MIDI learn - same accent ring as HardwareKnob's `highlighted`. */
  highlighted: boolean
  /** Small and uncaptioned, for a row of switches (the Mixer's channel strips). */
  compact?: boolean
  variant?: HardwareButtonProps['variant']
  onChange: (value: number) => void
  onContextMenu?: ((e: MouseEvent<HTMLElement>) => void) | undefined
}

/** On/off param button (the Mixer's Ø), captioned like the knobs it sits beside. */
export function ParamToggle({
  field,
  value,
  highlighted,
  compact = false,
  variant = 'default',
  onChange,
  onContextMenu,
}: ParamToggleProps) {
  const on = value >= 0.5
  return (
    <div
      className={styles.wrap}
      onContextMenu={(e) => {
        e.preventDefault()
        if (!field.disabled) onContextMenu?.(e)
      }}
    >
      <HardwareButton
        label={field.buttonLabel}
        ariaLabel={field.ariaLabel}
        title={field.description}
        active={on}
        variant={variant}
        tone="on"
        size={compact || field.small ? 'small' : 'medium'}
        disabled={field.disabled}
        onClick={() => onChange(on ? 0 : 1)}
        className={highlighted ? styles.highlighted : undefined}
      />
      {!compact && <span className={`label ${styles.caption}`}>{field.label}</span>}
    </div>
  )
}
