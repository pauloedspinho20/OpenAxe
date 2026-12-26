import { memo, useId } from 'react'
import styles from './HardwareKnob.module.css'
import { HARDWARE_KNOB_SIZES, KNOB_TICKS, valueToAngle, type HardwareKnobSize } from './geometry'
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
  /** Lines round the knob, from its min position to its max. On by default. */
  ticks?: boolean | undefined
  /** `side` puts the label and value to the right of the knob, for a row too low to stack them. */
  labelPlacement?: 'below' | 'side' | undefined
}

/** Distance from the knob's edge to the lines: past the 3px recess round it. */
const TICK_GAP = 4

/** Drawn in CSS pixels, so the lines stay crisp and equally thick at every knob size. */
const Ticks = memo(function Ticks({ size }: { size: number }) {
  const inner = size / 2 + TICK_GAP
  const major = Math.max(4, size * 0.1)
  return (
    <svg
      className={styles.ticks}
      viewBox={`${-size / 2} ${-size / 2} ${size} ${size}`}
      aria-hidden="true"
    >
      {KNOB_TICKS.map((tick) => (
        <line
          key={tick.angle}
          className={tick.major ? styles.tickMajor : undefined}
          y1={-inner}
          y2={-inner - (tick.major ? major : major * 0.6)}
          transform={`rotate(${tick.angle})`}
        />
      ))}
    </svg>
  )
})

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
  ticks = true,
  labelPlacement = 'below',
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
      className={`${styles.wrap} ${labelPlacement === 'side' ? styles.side : ''}`}
      style={labelPlacement === 'side' ? undefined : { width: displaySize }}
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
        className={`${styles.viewport} ${ticks ? styles.withTicks : ''} ${showLatheRings ? styles.latheRings : ''} ${dragging ? styles.dragging : ''} ${pointerFocus ? styles.pointerFocus : ''} ${disabled ? styles.disabled : ''} ${highlighted ? styles.highlighted : ''}`}
        {...sliderProps}
      >
        {ticks && <Ticks size={displaySize} />}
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
