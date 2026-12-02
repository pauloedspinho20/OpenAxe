import { memo, type ReactNode } from 'react'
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

const VintageSkirtSvg = memo(function VintageSkirtSvg({ id }: { id: string }) {
  return (
    <svg viewBox="0 0 128 128" className={styles.skirtSvg} aria-hidden="true">
      <defs>
        <radialGradient id={`${id}-skirt-grad`} cx="36%" cy="32%" r="72%">
          <stop offset="0%" stopColor="#3d3936" />
          <stop offset="55%" stopColor="#272321" />
          <stop offset="100%" stopColor="#161413" />
        </radialGradient>
      </defs>
      <path
        d={SCALLOPED_SKIRT_PATH}
        fill={`url(#${id}-skirt-grad)`}
        stroke="#0b0a09"
        strokeWidth="1.2"
      />
      <path
        d={SCALLOPED_RIDGE_PATH}
        fill="none"
        stroke="rgba(122, 116, 111, 0.48)"
        strokeWidth="1.4"
        strokeLinejoin="round"
      />
    </svg>
  )
})

const DarkSkirtSvg = memo(function DarkSkirtSvg({ id }: { id: string }) {
  return (
    <svg viewBox="0 0 128 128" className={styles.skirtSvg} aria-hidden="true">
      <defs>
        <radialGradient id={`${id}-dark-grad`} cx="36%" cy="32%" r="72%">
          <stop offset="0%" stopColor="#3c414a" />
          <stop offset="55%" stopColor="#23262c" />
          <stop offset="100%" stopColor="#0e1014" />
        </radialGradient>
      </defs>
      <path
        d={KNURLED_SKIRT_PATH}
        fill={`url(#${id}-dark-grad)`}
        stroke="#07080a"
        strokeWidth="1.1"
      />
      <circle
        cx="64"
        cy="64"
        r="51.5"
        fill="none"
        stroke="rgba(154, 163, 176, 0.28)"
        strokeWidth="1"
      />
    </svg>
  )
})

function renderVintageDefault({ id, angle }: HardwareKnobVariantRenderProps): ReactNode {
  return (
    <>
      <div className={styles.skirtShadow} aria-hidden="true" />
      <div
        className={styles.skirtLayer}
        data-testid="hardware-knob-skirt"
        aria-hidden="true"
        style={{ transform: `rotate(${angle}deg)` }}
      >
        <VintageSkirtSvg id={id} />
      </div>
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
      <div className={styles.darkSkirtShadow} aria-hidden="true" />
      <div
        className={styles.skirtLayer}
        data-testid="hardware-knob-skirt"
        aria-hidden="true"
        style={{ transform: `rotate(${angle}deg)` }}
      >
        <DarkSkirtSvg id={id} />
      </div>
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
