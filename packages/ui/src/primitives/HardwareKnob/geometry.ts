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

/** Lines round the knob, evenly spaced: the first is at min and the last at max. */
export const KNOB_TICK_COUNT = 11

export const KNOB_TICKS = Array.from({ length: KNOB_TICK_COUNT }, (_, i) => ({
  angle: MIN_KNOB_ANGLE + (i / (KNOB_TICK_COUNT - 1)) * KNOB_SWEEP_DEG,
  /** Min, centre and max are longer. */
  major: i % ((KNOB_TICK_COUNT - 1) / 2) === 0,
}))

type Point = readonly [number, number]

function polarPoint(angleRad: number, radius: number): Point {
  return [CENTER + radius * Math.sin(angleRad), CENTER - radius * Math.cos(angleRad)]
}

function fmt([x, y]: Point): string {
  return `${x.toFixed(2)} ${y.toFixed(2)}`
}

function polar(angleRad: number, radius: number): string {
  return fmt(polarPoint(angleRad, radius))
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

/**
 * Direction towards the light in screen space (y down): top-left, the same
 * light the skirt gradient (centred at 47, 42) and the drop shadows assume.
 */
export const KNOB_LIGHT = (() => {
  const x = 47 - CENTER
  const y = 42 - CENTER
  const len = Math.hypot(x, y)
  return { x: x / len, y: y / len }
})()

/** One face of the scalloped skirt's edge, for lighting it as the knob turns. */
export interface SkirtFacet {
  d: string
  /** Outward normal in the knob's own (unrotated) frame. */
  nx: number
  ny: number
  /** How much light the face can catch: the valleys are partly shaded. */
  weight: number
}

function radialNormal(angle: number) {
  return { nx: Math.sin(angle), ny: -Math.cos(angle) }
}

function segmentNormal(p: Point, q: Point) {
  const len = Math.hypot(q[0] - p[0], q[1] - p[1])
  const nx = (q[1] - p[1]) / len
  const ny = -(q[0] - p[0]) / len
  const mx = (p[0] + q[0]) / 2 - CENTER
  const my = (p[1] + q[1]) / 2 - CENTER
  return nx * mx + ny * my < 0 ? { nx: -nx, ny: -ny } : { nx, ny }
}

/**
 * The outline of buildScallopedSkirtPath(scale) split into faces: per lobe,
 * the valley before it, its left flank, its crest and its right flank.
 */
export function buildScallopedSkirtFacets(scale = 1): SkirtFacet[] {
  const facets: SkirtFacet[] = []
  for (let k = 0; k < LOBES; k++) {
    const center = (k + 0.5) * LOBE_STEP
    const flankStart = polarPoint(center - 17.5 * DEG, 47.4 * scale)
    const toothLeft = polarPoint(center - 5.5 * DEG, 56.8 * scale)
    const apex = polarPoint(center, 58.8 * scale)
    const toothRight = polarPoint(center + 5.5 * DEG, 56.8 * scale)
    const flankEnd = polarPoint(center + 17.5 * DEG, 47.4 * scale)
    const prevFlankEnd = polarPoint(center - LOBE_STEP + 17.5 * DEG, 47.4 * scale)
    const valley = polarPoint(k * LOBE_STEP, 45.6 * scale)

    facets.push(
      {
        d: `M ${fmt(prevFlankEnd)} Q ${fmt(valley)} ${fmt(flankStart)}`,
        ...radialNormal(k * LOBE_STEP),
        weight: 0.55,
      },
      {
        d: `M ${fmt(flankStart)} L ${fmt(toothLeft)}`,
        ...segmentNormal(flankStart, toothLeft),
        weight: 1,
      },
      {
        d: `M ${fmt(toothLeft)} Q ${fmt(apex)} ${fmt(toothRight)}`,
        ...radialNormal(center),
        weight: 1,
      },
      {
        d: `M ${fmt(toothRight)} L ${fmt(flankEnd)}`,
        ...segmentNormal(toothRight, flankEnd),
        weight: 1,
      },
    )
  }
  return facets
}

/** n·L for a face of a knob turned `angleDeg` clockwise: 1 faces the light. */
export function facetFacing(facet: SkirtFacet, angleDeg: number): number {
  const t = angleDeg * DEG
  const cos = Math.cos(t)
  const sin = Math.sin(t)
  const wx = facet.nx * cos - facet.ny * sin
  const wy = facet.nx * sin + facet.ny * cos
  return wx * KNOB_LIGHT.x + wy * KNOB_LIGHT.y
}
