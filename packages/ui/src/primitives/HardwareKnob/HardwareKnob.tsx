import { memo, useId } from 'react'
import styles from './HardwareKnob.module.css'
import { HARDWARE_KNOB_SIZES, valueToAngle, type HardwareKnobSize } from './geometry'
import { useRotaryControl } from './useRotaryControl'
import {
  resolveVariant,
  type HardwareKnobVariant,
  type HardwareKnobVariantRenderer,
} from './variants'

export interface HardwareKnobProps {
  label: string
  value: number
  min?: number | undefined
  max?: number | undefined
  step?: number | undefined
  defaultValue?: number | undefined
  onChange: (value: number) => void
  formatValue?: ((value: number) => string) | undefined
  disabled?: boolean | undefined
  /** Human-readable param help — rendered as native tooltip (title) and aria-describedby. */
  description?: string | undefined
  size?: HardwareKnobSize | number | undefined
  /** Built-in skin ('default' | 'dark') or custom key matched in `variantMap`. */
  variant?: HardwareKnobVariant | undefined
  /** Optional custom variant renderers; extends or overrides built-in skins. */
  variantMap?: Partial<Record<string, HardwareKnobVariantRenderer>> | undefined
  /**
   * Right-click handler for the whole knob (label included) - the web app
   * uses it to open a MIDI-mapping context menu.
   */
  onContextMenu?: React.MouseEventHandler<HTMLDivElement> | undefined
  /**
   * Highlights the knob viewport with the accent ring - e.g. while armed for
   * MIDI learn. Purely presentational.
   */
  highlighted?: boolean | undefined
}

/**
 * Vector SVG + CSS hardware rotary knob. Co-exists with `Knob` and supports
 * extensible hardware skins (`default` vintage scalloped brass, `dark`
 * anodized knurled, or custom entries via `variantMap`) with zero raster assets.
 */
export const HardwareKnob = memo(function HardwareKnob({
  label,
  value,
  min = 0,
  max = 1,
  step = 0.01,
  defaultValue,
  onChange,
  formatValue,
  disabled = false,
  description,
  size = 'medium',
  variant = 'default',
  variantMap,
  onContextMenu,
  highlighted = false,
}: HardwareKnobProps) {
  const id = useId()
  const descId = useId()
  const { dragging, pointerFocus, sliderProps } = useRotaryControl({
    value,
    min,
    max,
    step,
    defaultValue,
    disabled,
    onChange,
  })

  const displaySize = typeof size === 'number' ? size : HARDWARE_KNOB_SIZES[size]
  const showLatheRings = displaySize >= HARDWARE_KNOB_SIZES.big
  const angle = valueToAngle(value, min, max)
  const renderVariant = resolveVariant(variant, variantMap)

  return (
    <div
      className={styles.wrap}
      style={{ width: displaySize }}
      title={description}
      onContextMenu={onContextMenu}
    >
      {formatValue && <span className={styles.value}>{formatValue(value)}</span>}
      <div
        role="slider"
        tabIndex={disabled ? -1 : 0}
        aria-label={label}
        aria-valuemin={min}
        aria-valuemax={max}
        aria-valuenow={value}
        aria-disabled={disabled}
        aria-labelledby={id}
        aria-describedby={description ? descId : undefined}
        data-variant={variant}
        data-size={typeof size === 'string' ? size : undefined}
        style={{ width: displaySize, height: displaySize }}
        className={`${styles.viewport} ${showLatheRings ? styles.latheRings : ''} ${dragging ? styles.dragging : ''} ${pointerFocus ? styles.pointerFocus : ''} ${disabled ? styles.disabled : ''} ${highlighted ? styles.highlighted : ''}`}
        {...sliderProps}
      >
        {renderVariant({ id, angle })}
      </div>
      <span id={id} className={`label ${styles.label}`}>
        {label}
      </span>
      {description && (
        <span id={descId} className={styles.srOnly}>
          {description}
        </span>
      )}
    </div>
  )
})
