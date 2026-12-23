import type { ReactNode } from 'react'
import { HardwareKnob, type HardwareKnobProps } from '../HardwareKnob/HardwareKnob'
import hardwareStyles from '../HardwareKnob/HardwareKnob.module.css'
import { VintageSkirtSvg, type HardwareKnobVariantRenderProps } from '../HardwareKnob/variants'
import {
  AXE_ANGLE,
  AXE_PATH,
  AXE_STROKE_WIDTH,
  AXE_TRANSFORM,
  BADGE_GRADIENT,
  BADGE_OPACITY,
  BADGE_SHADING,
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

// The badge's look (shading and gradient) is defined once, in
// scripts/gen-brand-icons.mjs, and reaches this file through logoGeometry.ts.

function LogoCap({ id, angle, radius }: { id: string; angle: number; radius: number }) {
  const size = `${(radius / 64) * 100}%`
  const rotation = Number((angle - AXE_ANGLE).toFixed(2))
  const gradientId = `${id}-badge`
  const axe = (dx: number, dy: number, paint: string, opacity: number, key: string) => (
    <path
      key={key}
      d={AXE_PATH}
      transform={`translate(${dx} ${dy}) rotate(${rotation}) ${AXE_TRANSFORM}`}
      fill={paint}
      stroke={paint}
      strokeWidth={AXE_STROKE_WIDTH}
      strokeMiterlimit={3}
      opacity={opacity}
    />
  )
  return (
    <>
      <div
        className={hardwareStyles.cap}
        style={{ width: size, height: size }}
        aria-hidden="true"
      />
      <svg viewBox="0 0 128 128" className={styles.badge} aria-hidden="true">
        <defs>
          <linearGradient
            id={gradientId}
            gradientUnits="userSpaceOnUse"
            x1={BADGE_GRADIENT.x1}
            y1={BADGE_GRADIENT.y1}
            x2={BADGE_GRADIENT.x2}
            y2={BADGE_GRADIENT.y2}
          >
            {BADGE_GRADIENT.stops.map((color, i, all) => (
              <stop key={color} offset={i / (all.length - 1)} stopColor={color} />
            ))}
          </linearGradient>
        </defs>
        <g transform={`translate(64 64) scale(${radius / LOGO_CAP_RADIUS})`}>
          {BADGE_SHADING.map(({ dx, dy, color, opacity }, i) =>
            axe(dx, dy, color, opacity, `shade-${i}`),
          )}
          {axe(0, 0, `url(#${gradientId})`, BADGE_OPACITY, 'badge')}
        </g>
      </svg>
    </>
  )
}

function renderCap({ id, angle }: HardwareKnobVariantRenderProps): ReactNode {
  return (
    <>
      <div className={styles.capShadow} aria-hidden="true" />
      <LogoCap id={id} angle={angle} radius={SOLO_CAP_RADIUS} />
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
      <LogoCap id={id} angle={angle} radius={LOGO_CAP_RADIUS} />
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
  return <HardwareKnob ticks={false} {...props} variant={variant} variantMap={LOGO_VARIANTS} />
}
