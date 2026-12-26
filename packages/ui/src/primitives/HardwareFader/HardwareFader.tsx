import { memo, useDeferredValue, useId, useMemo, useRef } from 'react'
import styles from './HardwareFader.module.css'
import { normalizeValue, type HardwareFaderOrientation, type HardwareFaderSize } from './geometry'
import {
  resolveVariant,
  type HardwareFaderVariant,
  type HardwareFaderVariantRenderer,
} from './variants'

export interface HardwareFaderProps {
  label: string
  value: number
  min?: number | undefined
  max?: number | undefined
  step?: number | undefined
  onChange: (value: number) => void
  formatValue?: ((value: number) => string) | undefined
  disabled?: boolean | undefined
  /** `horizontal` is a compact left-to-right slider (e.g. a header volume control). */
  orientation?: HardwareFaderOrientation | undefined
  /** Hide the visible label (it stays as the accessible name). */
  hideLabel?: boolean | undefined
  /** Track length in px along the slider's axis (horizontal default 72; vertical default is the token height). */
  length?: number | undefined
  /**
   * A detent value (e.g. 0 dB on an EQ band): pointer drags within `snapThreshold`
   * of it land exactly on it, a tick marks it on the track, and double-click
   * resets to it. Keyboard steps are never snapped, so fine adjustment stays possible.
   */
  snapTo?: number | undefined
  /** Snap zone half-width in value units. Default: 4% of the range. */
  snapThreshold?: number | undefined
  /**
   * Where `formatValue` is shown: `label` (default) as text under the fader, or `tooltip`
   * as a bubble above it while hovering, focused or being dragged (saves the space).
   */
  valueDisplay?: 'label' | 'tooltip' | undefined
  /** Stretch the track to the parent's full height (parent must have a height) instead of a fixed length. */
  fill?: boolean | undefined
  /** Built-in skin ('default' brushed aluminum | 'dark' anodized charcoal) or custom key in `variantMap`. */
  variant?: HardwareFaderVariant | undefined
  /** Optional custom variant renderers; extends or overrides built-in skins. */
  variantMap?: Partial<Record<string, HardwareFaderVariantRenderer>> | undefined
  /** Cap & track scale: `'small'`, `'medium'` (default), or `'large'` (tall studio console cap). */
  size?: HardwareFaderSize | undefined
  /** Highlights the fader with the accent ring (e.g. while armed for MIDI learn). */
  highlighted?: boolean | undefined
}

/**
 * Vector SVG metallic linear fader built on a native range input for full
 * keyboard/touch accessibility. Co-exists with `Fader` and supports extensible
 * hardware skins (`default` brushed aluminum, `dark` anodized, or custom via
 * `variantMap`) with position-dependent top-left lighting and cast shadow.
 */
export const HardwareFader = memo(function HardwareFader({
  label,
  value,
  min = 0,
  max = 1.5,
  step = 0.01,
  onChange,
  formatValue,
  disabled = false,
  orientation = 'vertical',
  hideLabel = false,
  length,
  snapTo,
  snapThreshold,
  valueDisplay = 'label',
  fill = false,
  variant = 'default',
  variantMap,
  size = 'medium',
  highlighted = false,
}: HardwareFaderProps) {
  const id = useId()
  const horizontal = orientation === 'horizontal'
  const keyboard = useRef(false)
  const zone = snapThreshold ?? (max - min) * 0.04
  const normalized = normalizeValue(value, min, max)
  const pct = normalized * 100
  const snapPct = snapTo === undefined ? null : normalizeValue(snapTo, min, max) * 100
  const axis = length ?? (horizontal ? 72 : undefined)
  const renderVariant = resolveVariant(variant, variantMap)
  // The cap's position is urgent, its lighting is not: deferring the SVG lets a fast
  // drag move the cap at once and skip the lighting of positions already passed.
  const litAt = useDeferredValue(normalized)
  const cap = useMemo(
    () => renderVariant({ id, normalized: litAt, orientation, size }),
    [renderVariant, id, litAt, orientation, size],
  )
  const sizeClass = size === 'small' ? styles.sizeSmall : size === 'large' ? styles.sizeLarge : ''

  return (
    <div
      className={`${styles.wrap} ${horizontal ? styles.wrapH : ''} ${fill ? styles.wrapFill : ''} ${disabled ? styles.disabled : ''}`}
    >
      {formatValue && valueDisplay === 'label' && (
        <span className={styles.value}>{formatValue(value)}</span>
      )}
      <div
        className={`${styles.track} ${horizontal ? styles.trackH : ''} ${fill ? styles.trackFill : ''} ${sizeClass} ${highlighted ? styles.highlighted : ''}`}
        data-variant={variant}
        data-size={size}
        style={
          fill || axis === undefined ? undefined : horizontal ? { width: axis } : { height: axis }
        }
      >
        {formatValue && valueDisplay === 'tooltip' && (
          <span className={styles.tip} role="status">
            {formatValue(value)}
          </span>
        )}
        <span className={`${styles.groove} ${horizontal ? styles.grooveH : ''}`} aria-hidden />
        {snapPct !== null && (
          <span
            className={`${styles.snapMark} ${horizontal ? styles.snapMarkH : ''}`}
            style={horizontal ? { left: `${snapPct}%` } : { bottom: `${snapPct}%` }}
            aria-hidden
          />
        )}
        <div className={`${styles.capRail} ${horizontal ? styles.capRailH : ''}`} aria-hidden>
          <div
            className={`${styles.capLayer} ${horizontal ? styles.capLayerH : ''}`}
            data-testid="hardware-fader-cap"
            style={horizontal ? { left: `${pct}%` } : { bottom: `${pct}%` }}
          >
            {cap}
          </div>
        </div>
        <input
          type="range"
          className={`${styles.input} ${horizontal ? styles.inputH : ''}`}
          min={min}
          max={max}
          step={step}
          value={value}
          disabled={disabled}
          onKeyDown={() => {
            keyboard.current = true
          }}
          onPointerDown={() => {
            keyboard.current = false
          }}
          onDoubleClick={snapTo === undefined ? undefined : () => onChange(snapTo)}
          onChange={(event) => {
            const next = Number(event.target.value)
            const snap =
              snapTo !== undefined && !keyboard.current && Math.abs(next - snapTo) <= zone
            onChange(snap ? snapTo : next)
          }}
          aria-label={label}
        />
      </div>
      {!hideLabel && <span className={styles.label}>{label}</span>}
    </div>
  )
})
