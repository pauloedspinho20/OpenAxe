import type { ReactNode } from 'react'
import { HardwareKnob, type HardwareKnobProps } from '../HardwareKnob/HardwareKnob'
import hardwareStyles from '../HardwareKnob/HardwareKnob.module.css'
import { VintageSkirtSvg, type HardwareKnobVariantRenderProps } from '../HardwareKnob/variants'
import {
  AXE_ANGLE,
  AXE_PATH,
  AXE_STROKE_WIDTH,
  AXE_TRANSFORM,
  LOGO_CAP_RADIUS,
} from './logoGeometry'
import styles from './LogoKnob.module.css'

/** 'cap' is the gold logo cap alone; 'knob' adds the scalloped black skirt. */
export type LogoKnobVariant = 'cap' | 'knob'

export interface LogoKnobProps extends Omit<HardwareKnobProps, 'variant' | 'variantMap'> {
  variant?: LogoKnobVariant | undefined
}

/** Cap radius when it stands alone and fills the 128x128 viewBox. */
const SOLO_CAP_RADIUS = 60

/**
 * The badge's shading, back to front. Offsets are applied outside the
 * rotation so the light stays put while the axe turns, like the cap's own
 * reflections.
 */
const BADGE_LAYERS = [
  { dx: 1.5, dy: 1.9, color: '#4a3a1c', opacity: 0.28 },
  { dx: 0.9, dy: 1.1, color: '#3a2c14', opacity: 0.5 },
  { dx: -0.45, dy: -0.55, color: '#fff6dc', opacity: 0.9 },
  { dx: 0, dy: 0, color: '#232017', opacity: 1 },
]

function LogoCap({ angle, radius }: { angle: number; radius: number }) {
  const size = `${(radius / 64) * 100}%`
  const rotation = Number((angle - AXE_ANGLE).toFixed(2))
  return (
    <>
      <div
        className={hardwareStyles.cap}
        style={{ width: size, height: size }}
        aria-hidden="true"
      />
      <svg viewBox="0 0 128 128" className={styles.badge} aria-hidden="true">
        <g transform={`translate(64 64) scale(${radius / LOGO_CAP_RADIUS})`}>
          {BADGE_LAYERS.map(({ dx, dy, color, opacity }) => (
            <path
              key={color}
              d={AXE_PATH}
              transform={`translate(${dx} ${dy}) rotate(${rotation}) ${AXE_TRANSFORM}`}
              fill={color}
              stroke={color}
              strokeWidth={AXE_STROKE_WIDTH}
              strokeMiterlimit={3}
              opacity={opacity}
            />
          ))}
        </g>
      </svg>
    </>
  )
}

function renderCap({ angle }: HardwareKnobVariantRenderProps): ReactNode {
  return (
    <>
      <div className={styles.capShadow} aria-hidden="true" />
      <LogoCap angle={angle} radius={SOLO_CAP_RADIUS} />
    </>
  )
}

function renderKnob({ id, angle }: HardwareKnobVariantRenderProps): ReactNode {
  return (
    <>
      <div className={hardwareStyles.skirtShadow} aria-hidden="true" />
      <div
        className={hardwareStyles.skirtLayer}
        style={{ transform: `rotate(${angle}deg)` }}
        aria-hidden="true"
      >
        <VintageSkirtSvg id={id} angle={angle} />
      </div>
      <LogoCap angle={angle} radius={LOGO_CAP_RADIUS} />
    </>
  )
}

const LOGO_VARIANTS = { cap: renderCap, knob: renderKnob }

/**
 * The OpenAxe logo as a working rotary control: a HardwareKnob whose pointer
 * is the axe. Takes every HardwareKnob prop, so it is controlled through
 * `value` / `onChange` and can drive anything, including a visual scene.
 */
export function LogoKnob({ variant = 'cap', ...props }: LogoKnobProps) {
  return <HardwareKnob {...props} variant={variant} variantMap={LOGO_VARIANTS} />
}
