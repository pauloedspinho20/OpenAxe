export const HARDWARE_KNOB_SIZES = {
  small: 40,
  medium: 56,
  big: 72,
} as const

export type HardwareKnobSize = keyof typeof HARDWARE_KNOB_SIZES

export const MIN_KNOB_ANGLE = -135
export const MAX_KNOB_ANGLE = 135
export const KNOB_SWEEP_DEG = MAX_KNOB_ANGLE - MIN_KNOB_ANGLE

const CENTER = 64
const LOBES = 7
const LOBE_STEP = (Math.PI * 2) / LOBES
const DEG = Math.PI / 180

export function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value))
}

export function valueToAngle(value: number, min: number, max: number): number {
  if (max <= min || !Number.isFinite(value) || !Number.isFinite(min) || !Number.isFinite(max)) {
    return MIN_KNOB_ANGLE
  }
  const normalized = clamp((value - min) / (max - min), 0, 1)
  return MIN_KNOB_ANGLE + normalized * KNOB_SWEEP_DEG
}

function polar(angleRad: number, radius: number): string {
  const x = CENTER + radius * Math.sin(angleRad)
  const y = CENTER - radius * Math.cos(angleRad)
  return `${x.toFixed(2)} ${y.toFixed(2)}`
}

export function buildScallopedSkirtPath(scale = 1): string {
  const parts: string[] = []
  for (let k = 0; k < LOBES; k++) {
    const center = (k + 0.5) * LOBE_STEP
    const valley = k * LOBE_STEP
    const fLeftStart = polar(center - 17.5 * DEG, 47.4 * scale)
    const tLeft = polar(center - 5.5 * DEG, 56.8 * scale)
    const tApex = polar(center, 58.8 * scale)
    const tRight = polar(center + 5.5 * DEG, 56.8 * scale)
    const fRightEnd = polar(center + 17.5 * DEG, 47.4 * scale)

    if (k === 0) {
      parts.push(`M ${fLeftStart}`)
    } else {
      parts.push(`Q ${polar(valley, 45.6 * scale)} ${fLeftStart}`)
    }
    parts.push(`L ${tLeft} Q ${tApex} ${tRight} L ${fRightEnd}`)
  }
  const firstLeftStart = polar(0.5 * LOBE_STEP - 17.5 * DEG, 47.4 * scale)
  parts.push(`Q ${polar(0, 45.6 * scale)} ${firstLeftStart} Z`)
  return parts.join(' ')
}

export function buildKnurledSkirtPath(teeth = 28, innerR = 52.5, outerR = 56.5): string {
  const samples = teeth * 8
  const midR = (innerR + outerR) / 2
  const amp = (outerR - innerR) / 2
  const parts: string[] = []
  for (let i = 0; i < samples; i++) {
    const theta = (i / samples) * Math.PI * 2
    const r = midR + amp * Math.cos(teeth * theta)
    parts.push(`${i === 0 ? 'M' : 'L'} ${polar(theta, r)}`)
  }
  parts.push('Z')
  return parts.join(' ')
}
