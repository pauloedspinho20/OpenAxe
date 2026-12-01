import type { ReactNode } from 'react'
import styles from './HardwareKnob.module.css'
import { buildKnurledSkirtPath, buildScallopedSkirtPath } from './geometry'

export type BuiltinHardwareKnobVariant = 'default' | 'dark'
export type HardwareKnobVariant = BuiltinHardwareKnobVariant | (string & {})

export interface HardwareKnobVariantRenderProps {
  id: string
  angle: number
}

export type HardwareKnobVariantRenderer = (props: HardwareKnobVariantRenderProps) => ReactNode

const SCALLOPED_SKIRT_PATH = buildScallopedSkirtPath(1)
const SCALLOPED_RIDGE_PATH = buildScallopedSkirtPath(0.865)
const KNURLED_SKIRT_PATH = buildKnurledSkirtPath(28, 52.5, 56.5)

const isDev = Boolean((import.meta as { env?: { DEV?: boolean } }).env?.DEV)
const warnedVariants = new Set<string>()

function renderVintageDefault({ id, angle }: HardwareKnobVariantRenderProps): ReactNode {
  return (
    <>
      <svg viewBox="0 0 128 128" className={styles.skirtSvg} aria-hidden="true">
        <defs>
          <linearGradient id={`${id}-skirt-grad`} x1="0.15" y1="0.12" x2="0.88" y2="0.9">
            <stop offset="0%" stopColor="#45413e" />
            <stop offset="48%" stopColor="#292523" />
            <stop offset="100%" stopColor="#141211" />
          </linearGradient>
          <linearGradient id={`${id}-ridge-grad`} x1="0.15" y1="0.1" x2="0.85" y2="0.9">
            <stop offset="0%" stopColor="#7a746f" stopOpacity="0.6" />
            <stop offset="50%" stopColor="#423d3a" stopOpacity="0.35" />
            <stop offset="100%" stopColor="#100e0d" stopOpacity="0.55" />
          </linearGradient>
          <clipPath id={`${id}-skirt-clip`}>
            <path d={SCALLOPED_SKIRT_PATH} transform={`rotate(${angle} 64 64)`} />
          </clipPath>
          <filter
            id={`${id}-bevel`}
            filterUnits="userSpaceOnUse"
            x="-12"
            y="-12"
            width="152"
            height="152"
          >
            <feOffset in="SourceAlpha" dx="2" dy="3" result="drop-off" />
            <feGaussianBlur in="drop-off" stdDeviation="2.4" result="drop-blur" />
            <feFlood floodColor="#000000" floodOpacity="0.5" result="drop-color" />
            <feComposite in="drop-color" in2="drop-blur" operator="in" result="drop-shadow" />

            <feOffset in="SourceAlpha" dx="2.0" dy="2.0" result="hi-off" />
            <feGaussianBlur in="hi-off" stdDeviation="1.0" result="hi-blur" />
            <feComposite in="SourceAlpha" in2="hi-blur" operator="out" result="hi-mask" />
            <feFlood floodColor="#7c7670" floodOpacity="0.68" result="hi-color" />
            <feComposite in="hi-color" in2="hi-mask" operator="in" result="inner-hi" />

            <feOffset in="SourceAlpha" dx="-2.2" dy="-2.4" result="sh-off" />
            <feGaussianBlur in="sh-off" stdDeviation="1.1" result="sh-blur" />
            <feComposite in="SourceAlpha" in2="sh-blur" operator="out" result="sh-mask" />
            <feFlood floodColor="#040404" floodOpacity="0.92" result="sh-color" />
            <feComposite in="sh-color" in2="sh-mask" operator="in" result="inner-sh" />

            <feMerge>
              <feMergeNode in="drop-shadow" />
              <feMergeNode in="SourceGraphic" />
              <feMergeNode in="inner-hi" />
              <feMergeNode in="inner-sh" />
            </feMerge>
          </filter>
        </defs>
        <g filter={`url(#${id}-bevel)`}>
          <rect
            x="0"
            y="0"
            width="128"
            height="128"
            fill={`url(#${id}-skirt-grad)`}
            clipPath={`url(#${id}-skirt-clip)`}
          />
        </g>
        <path
          d={SCALLOPED_RIDGE_PATH}
          transform={`rotate(${angle} 64 64)`}
          fill="none"
          stroke={`url(#${id}-ridge-grad)`}
          strokeWidth="1.4"
          strokeLinejoin="round"
        />
      </svg>
      <div className={styles.cap} aria-hidden="true" />
      <div
        className={styles.pointerLayer}
        aria-hidden="true"
        style={{ transform: `rotate(${angle}deg)` }}
      >
        <div className={styles.pointer} />
      </div>
    </>
  )
}

function renderDarkKnurled({ id, angle }: HardwareKnobVariantRenderProps): ReactNode {
  return (
    <>
      <svg viewBox="0 0 128 128" className={styles.skirtSvg} aria-hidden="true">
        <defs>
          <linearGradient id={`${id}-dark-grad`} x1="0.14" y1="0.12" x2="0.88" y2="0.9">
            <stop offset="0%" stopColor="#464b54" />
            <stop offset="48%" stopColor="#23262c" />
            <stop offset="100%" stopColor="#0d0f13" />
          </linearGradient>
          <clipPath id={`${id}-dark-clip`}>
            <path d={KNURLED_SKIRT_PATH} transform={`rotate(${angle} 64 64)`} />
          </clipPath>
          <filter
            id={`${id}-dark-bevel`}
            filterUnits="userSpaceOnUse"
            x="-12"
            y="-12"
            width="152"
            height="152"
          >
            <feOffset in="SourceAlpha" dx="2" dy="3" result="drop-off" />
            <feGaussianBlur in="drop-off" stdDeviation="2.4" result="drop-blur" />
            <feFlood floodColor="#000000" floodOpacity="0.55" result="drop-color" />
            <feComposite in="drop-color" in2="drop-blur" operator="in" result="drop-shadow" />

            <feOffset in="SourceAlpha" dx="1.8" dy="1.8" result="hi-off" />
            <feGaussianBlur in="hi-off" stdDeviation="0.9" result="hi-blur" />
            <feComposite in="SourceAlpha" in2="hi-blur" operator="out" result="hi-mask" />
            <feFlood floodColor="#9aa3b0" floodOpacity="0.62" result="hi-color" />
            <feComposite in="hi-color" in2="hi-mask" operator="in" result="inner-hi" />

            <feOffset in="SourceAlpha" dx="-2.0" dy="-2.2" result="sh-off" />
            <feGaussianBlur in="sh-off" stdDeviation="1.0" result="sh-blur" />
            <feComposite in="SourceAlpha" in2="sh-blur" operator="out" result="sh-mask" />
            <feFlood floodColor="#020304" floodOpacity="0.95" result="sh-color" />
            <feComposite in="sh-color" in2="sh-mask" operator="in" result="inner-sh" />

            <feMerge>
              <feMergeNode in="drop-shadow" />
              <feMergeNode in="SourceGraphic" />
              <feMergeNode in="inner-hi" />
              <feMergeNode in="inner-sh" />
            </feMerge>
          </filter>
        </defs>
        <g filter={`url(#${id}-dark-bevel)`}>
          <rect
            x="0"
            y="0"
            width="128"
            height="128"
            fill={`url(#${id}-dark-grad)`}
            clipPath={`url(#${id}-dark-clip)`}
          />
        </g>
      </svg>
      <div className={styles.darkCap} aria-hidden="true" />
      <div
        className={styles.pointerLayer}
        aria-hidden="true"
        style={{ transform: `rotate(${angle}deg)` }}
      >
        <div className={styles.darkPointer} />
      </div>
    </>
  )
}

export const HARDWARE_KNOB_VARIANTS: Record<
  BuiltinHardwareKnobVariant,
  HardwareKnobVariantRenderer
> = {
  default: renderVintageDefault,
  dark: renderDarkKnurled,
}

export function resolveVariant(
  variant: string,
  variantMap?: Partial<Record<string, HardwareKnobVariantRenderer>> | undefined,
): HardwareKnobVariantRenderer {
  const custom = variantMap?.[variant]
  if (custom) return custom

  if (Object.hasOwn(HARDWARE_KNOB_VARIANTS, variant)) {
    return HARDWARE_KNOB_VARIANTS[variant as BuiltinHardwareKnobVariant]
  }

  if (isDev && !warnedVariants.has(variant)) {
    warnedVariants.add(variant)
    console.warn(`HardwareKnob: unknown variant "${variant}", falling back to "default".`)
  }
  return HARDWARE_KNOB_VARIANTS.default
}
