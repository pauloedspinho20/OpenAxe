export const HARDWARE_SWITCH_SIZES = {
  small: 34,
  medium: 42,
  big: 56,
} as const

export type HardwareSwitchSize = keyof typeof HARDWARE_SWITCH_SIZES

export const SWITCH_VIEWBOX_WIDTH = 128
export const SWITCH_VIEWBOX_HEIGHT = 84
export const SWITCH_CX = 64
export const SWITCH_CY = 42
export const SWITCH_ASPECT_RATIO = SWITCH_VIEWBOX_WIDTH / SWITCH_VIEWBOX_HEIGHT

/**
 * Fixed top-left light direction in screen space (y down), matching
 * HardwareKnob's KNOB_LIGHT ((47, 42) relative to (64, 64)).
 */
export const SWITCH_LIGHT = (() => {
  const x = 47 - 64
  const y = 42 - 64
  const len = Math.hypot(x, y)
  return { x: x / len, y: y / len }
})()

type Point = readonly [number, number]

function fmt([x, y]: Point): string {
  return `${x.toFixed(2)} ${y.toFixed(2)}`
}

function hexVertex(index: number, radius: number): Point {
  // Flat top & bottom edges, pointy left & right vertices (0°, 60°, 120°, ...)
  const angle = (index * Math.PI) / 3
  return [SWITCH_CX + radius * Math.cos(angle), SWITCH_CY + radius * Math.sin(angle)]
}

/**
 * Rounded hexagonal nut silhouette (flat top/bottom, pointy left/right)
 * inspired by a miniature guitar amp/pedal toggle bushing nut.
 */
export function buildHexNutPath(radius = 35, cornerPull = 0.14): string {
  const vertices: Point[] = Array.from({ length: 6 }, (_, i) => hexVertex(i, radius))
  const parts: string[] = []

  for (let i = 0; i < 6; i++) {
    const prev = vertices[(i + 5) % 6]!
    const curr = vertices[i]!
    const next = vertices[(i + 1) % 6]!

    const entry: Point = [
      curr[0] + (prev[0] - curr[0]) * cornerPull,
      curr[1] + (prev[1] - curr[1]) * cornerPull,
    ]
    const exit: Point = [
      curr[0] + (next[0] - curr[0]) * cornerPull,
      curr[1] + (next[1] - curr[1]) * cornerPull,
    ]

    if (i === 0) {
      parts.push(`M ${fmt(entry)}`)
    } else {
      parts.push(`L ${fmt(entry)}`)
    }
    parts.push(`Q ${fmt(curr)} ${fmt(exit)}`)
  }

  parts.push('Z')
  return parts.join(' ')
}

export interface HexFacet {
  d: string
  nx: number
  ny: number
}

/**
 * The six beveled edges of the hex nut with outward normals, used to light
 * each edge from `SWITCH_LIGHT` (bright glint on top/upper-left, dark shade
 * on bottom/lower-right).
 */
export function buildHexNutFacets(radius = 34.2, cornerPull = 0.14): HexFacet[] {
  const vertices: Point[] = Array.from({ length: 6 }, (_, i) => hexVertex(i, radius))
  const facets: HexFacet[] = []

  for (let i = 0; i < 6; i++) {
    const a = vertices[i]!
    const b = vertices[(i + 1) % 6]!
    const start: Point = [a[0] + (b[0] - a[0]) * cornerPull, a[1] + (b[1] - a[1]) * cornerPull]
    const end: Point = [b[0] + (a[0] - b[0]) * cornerPull, b[1] + (a[1] - b[1]) * cornerPull]

    const dx = end[0] - start[0]
    const dy = end[1] - start[1]
    const len = Math.hypot(dx, dy)
    let nx = dy / len
    let ny = -dx / len
    const mx = (start[0] + end[0]) / 2 - SWITCH_CX
    const my = (start[1] + end[1]) / 2 - SWITCH_CY
    if (nx * mx + ny * my < 0) {
      nx = -nx
      ny = -ny
    }

    facets.push({
      d: `M ${fmt(start)} L ${fmt(end)}`,
      nx,
      ny,
    })
  }

  return facets
}

/** n · L for a hex nut edge against the fixed top-left light source. */
export function hexFacetFacing(facet: HexFacet): number {
  return facet.nx * SWITCH_LIGHT.x + facet.ny * SWITCH_LIGHT.y
}

export interface SwitchLighting {
  /** -1 = left (OFF), +1 = right (ON) */
  tilt: -1 | 1
  /** Lever tip center in SVG coordinates */
  tipX: number
  tipY: number
  /** Tip dome radii (slightly elliptical due to perspective foreshortening) */
  tipRx: number
  tipRy: number
  /** Tapered bat-handle shaft outline path */
  shaftPath: string
  /** Upper specular highlight ribbon along the shaft */
  shaftHighlightPath: string
  /** Cast shadow thrown by the lever onto the collar/nut opposite SWITCH_LIGHT */
  castShadowPath: string
  /** Scalar [0..1]: how directly the lever points toward the top-left light */
  lightExposure: number
  /** Focal point for the tip dome's metallic radial gradient */
  tipGradFx: number
  tipGradFy: number
  /** Specular glint position on the tip dome */
  tipSpecularCx: number
  tipSpecularCy: number
  /** Intensity of the tip specular crescent (brighter when pointing toward light) */
  tipSpecularOpacity: number
  /** Intensity of the shaft upper-edge specular streak */
  shaftSpecularOpacity: number
  /** Cast shadow opacity (stronger and longer when leaning away from light) */
  castShadowOpacity: number
}

const LEVER_REACH = 40.5
const BASE_HALF_H = 6.0
const TIP_HALF_H = 15.2
const TIP_RX = 14.6
const TIP_RY = 15.2

/**
 * Computes the horizontal bat-handle geometry and position-dependent lighting
 * from the fixed top-left light vector `SWITCH_LIGHT`.
 *
 * - `checked = false` (`tilt = -1`, pointing left): lever leans toward the
 *   top-left light, giving a brighter tip highlight and a compact shadow tucked
 *   under the lower-right side of the shaft.
 * - `checked = true` (`tilt = +1`, pointing right): lever leans away from the
 *   light, creating a stronger grazing streak along the upper shaft, a cooler
 *   shaded outer tip, and a longer shadow cast across the right hex face.
 */
export function computeSwitchLighting(checked: boolean): SwitchLighting {
  const tilt: -1 | 1 = checked ? 1 : -1
  // Dot product of horizontal lever direction (tilt, 0) with SWITCH_LIGHT
  const alignment = tilt * SWITCH_LIGHT.x // > 0 when left (-1), < 0 when right (+1)
  const lightExposure = (alignment + 1) / 2 // ~0.81 left (OFF), ~0.19 right (ON)

  const baseX = SWITCH_CX - tilt * 2.5
  const tipX = SWITCH_CX + tilt * LEVER_REACH
  const tipY = SWITCH_CY

  // Tapered bat shaft from recessed cavity base to the tip equator
  const shaftPath = [
    `M ${baseX.toFixed(2)} ${(SWITCH_CY - BASE_HALF_H).toFixed(2)}`,
    `L ${tipX.toFixed(2)} ${(tipY - TIP_HALF_H).toFixed(2)}`,
    `L ${tipX.toFixed(2)} ${(tipY + TIP_HALF_H).toFixed(2)}`,
    `L ${baseX.toFixed(2)} ${(SWITCH_CY + BASE_HALF_H).toFixed(2)}`,
    'Z',
  ].join(' ')

  // Specular streak running along the upper lit flank of the cylindrical shaft
  const streakStartX = SWITCH_CX + tilt * 3
  const streakEndX = SWITCH_CX + tilt * (LEVER_REACH - 6)
  const shaftHighlightPath = [
    `M ${streakStartX.toFixed(2)} ${(SWITCH_CY - BASE_HALF_H * 0.5).toFixed(2)}`,
    `L ${streakEndX.toFixed(2)} ${(tipY - TIP_HALF_H * 0.58).toFixed(2)}`,
    `L ${streakEndX.toFixed(2)} ${(tipY - TIP_HALF_H * 0.16).toFixed(2)}`,
    `L ${streakStartX.toFixed(2)} ${(SWITCH_CY - BASE_HALF_H * 0.14).toFixed(2)}`,
    'Z',
  ].join(' ')

  // Cast shadow projects opposite SWITCH_LIGHT (down and to the right)
  const shadowDirX = -SWITCH_LIGHT.x
  const shadowDirY = -SWITCH_LIGHT.y
  const shadowDist = checked ? 14 : 9
  const shadowTipX = tipX + shadowDirX * shadowDist
  const shadowTipY = tipY + shadowDirY * shadowDist + 1.5
  const shadowBaseX = SWITCH_CX + shadowDirX * 4
  const shadowBaseY = SWITCH_CY + shadowDirY * 4

  const castShadowPath = [
    `M ${shadowBaseX.toFixed(2)} ${(shadowBaseY - 4.5).toFixed(2)}`,
    `L ${shadowTipX.toFixed(2)} ${(shadowTipY - 10.5).toFixed(2)}`,
    `Q ${(shadowTipX + tilt * 12).toFixed(2)} ${shadowTipY.toFixed(2)} ${shadowTipX.toFixed(2)} ${(shadowTipY + 11.5).toFixed(2)}`,
    `L ${shadowBaseX.toFixed(2)} ${(shadowBaseY + 6.5).toFixed(2)}`,
    'Z',
  ].join(' ')

  // Tip dome radial focal point shifts toward the top-left light source
  const tipGradFx = tipX + SWITCH_LIGHT.x * (checked ? 5.8 : 7.0)
  const tipGradFy = tipY + SWITCH_LIGHT.y * (checked ? 6.2 : 6.8)

  // Crisp specular glint on the rounded dome
  const tipSpecularCx = tipX + SWITCH_LIGHT.x * (checked ? 6.0 : 5.4)
  const tipSpecularCy = tipY + SWITCH_LIGHT.y * (checked ? 6.6 : 6.4)

  return {
    tilt,
    tipX,
    tipY,
    tipRx: TIP_RX,
    tipRy: TIP_RY,
    shaftPath,
    shaftHighlightPath,
    castShadowPath,
    lightExposure,
    tipGradFx,
    tipGradFy,
    tipSpecularCx,
    tipSpecularCy,
    tipSpecularOpacity: checked ? 0.78 : 0.96,
    shaftSpecularOpacity: checked ? 0.56 : 0.44,
    castShadowOpacity: checked ? 0.52 : 0.36,
  }
}
