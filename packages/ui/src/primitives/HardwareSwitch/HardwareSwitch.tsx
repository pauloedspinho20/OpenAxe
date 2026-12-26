import { memo, useId } from 'react'
import styles from './HardwareSwitch.module.css'
import { HARDWARE_SWITCH_SIZES, SWITCH_ASPECT_RATIO, type HardwareSwitchSize } from './geometry'
import {
  resolveVariant,
  type HardwareSwitchVariant,
  type HardwareSwitchVariantRenderer,
} from './variants'

export interface HardwareSwitchProps {
  label: string
  checked: boolean
  onChange: (checked: boolean) => void
  disabled?: boolean | undefined
  labelPosition?: 'top' | 'left' | 'right' | undefined
  /** Human-readable help — rendered as native tooltip (title) and aria-describedby. */
  description?: string | undefined
  size?: HardwareSwitchSize | number | undefined
  /** Built-in skin ('default' chrome/steel | 'dark' anodized) or custom key matched in `variantMap`. */
  variant?: HardwareSwitchVariant | undefined
  /** Optional custom variant renderers; extends or overrides built-in skins. */
  variantMap?: Partial<Record<string, HardwareSwitchVariantRenderer>> | undefined
  /** Right-click handler for the whole switch (e.g. MIDI-mapping context menu). */
  onContextMenu?: React.MouseEventHandler<HTMLLabelElement> | undefined
  /** Highlights the switch with the accent ring (e.g. while armed for MIDI learn). */
  highlighted?: boolean | undefined
  /** Show the integrated ON/OFF status LED beside the switch. Defaults to `true`. */
  led?: boolean | undefined
}

/**
 * Vector SVG horizontal metallic toggle switch. Co-exists with `Toggle` and
 * supports extensible hardware skins (`default` chrome/steel, `dark` anodized,
 * or custom entries via `variantMap`) with position-dependent top-left lighting
 * and cast shadow.
 */
export const HardwareSwitch = memo(function HardwareSwitch({
  label,
  checked,
  onChange,
  disabled = false,
  labelPosition = 'top',
  description,
  size = 'medium',
  variant = 'default',
  variantMap,
  onContextMenu,
  highlighted = false,
  led = true,
}: HardwareSwitchProps) {
  const id = useId()
  const labelId = useId()
  const descId = useId()

  const width = typeof size === 'number' ? size : HARDWARE_SWITCH_SIZES[size]
  const height = Math.round(width / SWITCH_ASPECT_RATIO)
  const renderVariant = resolveVariant(variant, variantMap)

  const positionClass =
    labelPosition === 'left'
      ? styles.labelLeft
      : labelPosition === 'right'
        ? styles.labelRight
        : styles.labelTop

  return (
    <label
      className={`${styles.wrap} ${disabled ? styles.disabled : ''} ${positionClass}`}
      title={description}
      onContextMenu={onContextMenu}
    >
      <span id={labelId} className={`label ${styles.label}`}>
        {label}
      </span>
      <button
        type="button"
        role="switch"
        aria-checked={checked}
        aria-labelledby={labelId}
        aria-describedby={description ? descId : undefined}
        disabled={disabled}
        data-variant={variant}
        className={`${styles.button} ${highlighted ? styles.highlighted : ''}`}
        onClick={() => onChange(!checked)}
      >
        <span
          className={styles.viewport}
          data-testid="hardware-switch-viewport"
          style={{ width, height }}
        >
          {renderVariant({ id, checked })}
        </span>
        {led && (
          <span
            className={`${styles.led} ${checked ? styles.ledOn : ''}`}
            data-testid="hardware-switch-led"
            data-state={checked ? 'on' : 'off'}
            aria-hidden="true"
          />
        )}
      </button>
      {description && (
        <span id={descId} className={styles.srOnly}>
          {description}
        </span>
      )}
    </label>
  )
})
