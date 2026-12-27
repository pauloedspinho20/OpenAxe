export type HardwareFaderOrientation = 'vertical' | 'horizontal'

export const HARDWARE_FADER_SIZES = {
  small: { capWidth: 20, capHeight: 14, trackWidth: 24, railInset: 8 },
  medium: { capWidth: 24, capHeight: 16, trackWidth: 28, railInset: 9 },
  large: { capWidth: 24, capHeight: 40, trackWidth: 34, railInset: 21 },
} as const

export type HardwareFaderSize = keyof typeof HARDWARE_FADER_SIZES

/**
 * Fixed top-left light direction in screen space (y down), matching
 * HardwareKnob's KNOB_LIGHT ((47, 42) relative to (64, 64)).
 */
export const FADER_LIGHT = (() => {
  const x = 47 - 64
  const y = 42 - 64
  const len = Math.hypot(x, y)
  return { x: x / len, y: y / len }
})()

/** Compact cap SVG viewBox dimensions (horizontal rotates 90 deg). */
export const CAP_VB_W = 48
export const CAP_VB_H = 32

/** Tall console-mixer cap SVG viewBox dimensions for `size="large"`. */
export const LARGE_CAP_VB_W = 40
export const LARGE_CAP_VB_H = 68

export function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value))
}

export function normalizeValue(value: number, min: number, max: number): number {
  if (max <= min || !Number.isFinite(value) || !Number.isFinite(min) || !Number.isFinite(max)) {
    return 0
  }
  return clamp((value - min) / (max - min), 0, 1)
}

export interface CapFacet {
  d: string
  /** Outward normal in screen space. */
  nx: number
  ny: number
}

/**
 * The four beveled perimeter edges of the rectangular metallic fader cap
 * (top, right, bottom, left) with screen-space outward normals for
 * directional lighting against `FADER_LIGHT`.
 */
export function buildCapFacets(w = CAP_VB_W, h = CAP_VB_H, inset = 2.5, r = 3): CapFacet[] {
  const x0 = inset
  const y0 = inset
  const x1 = w - inset
  const y1 = h - inset
  return [
    {
      d: `M ${(x0 + r).toFixed(2)} ${y0.toFixed(2)} L ${(x1 - r).toFixed(2)} ${y0.toFixed(2)}`,
      nx: 0,
      ny: -1,
    },
    {
      d: `M ${x1.toFixed(2)} ${(y0 + r).toFixed(2)} L ${x1.toFixed(2)} ${(y1 - r).toFixed(2)}`,
      nx: 1,
      ny: 0,
    },
    {
      d: `M ${(x1 - r).toFixed(2)} ${y1.toFixed(2)} L ${(x0 + r).toFixed(2)} ${y1.toFixed(2)}`,
      nx: 0,
      ny: 1,
    },
    {
      d: `M ${x0.toFixed(2)} ${(y1 - r).toFixed(2)} L ${x0.toFixed(2)} ${(y0 + r).toFixed(2)}`,
      nx: -1,
      ny: 0,
    },
  ]
}

/** n · L for a cap bevel edge against the fixed top-left light source. */
export function capFacetFacing(facet: CapFacet): number {
  return facet.nx * FADER_LIGHT.x + facet.ny * FADER_LIGHT.y
}

export interface FaderLighting {
  /** Normalized position along the track [0..1] (0 = bottom/left, 1 = top/right). */
  normalized: number
  /** How directly the cap sits under the fixed top-left light [0..1]. */
  lightExposure: number
  /**
   * Shift of the metallic specular band across the concave saddle (in % points,
   * roughly -8 to +8) so reflections visibly glide as the fader moves.
   */
  specularShift: number
  /** Intensity of the lit top/left bevel glints [0..1]. */
  glintIntensity: number
  /** Intensity of the shaded bottom/right bevels [0..1]. */
  shadeIntensity: number
  /** Cast drop shadow offset in SVG units (away from top-left light). */
  shadowDx: number
  shadowDy: number
  /** Cast drop shadow opacity. */
  shadowOpacity: number
}

/**
 * Computes position-dependent lighting and cast shadow for the metallic fader
 * cap relative to the fixed top-left light vector `FADER_LIGHT`.
 *
 * - Vertical: `normalized = 1` (top) is closest to the top-left light, giving
 *   brighter top bevels, a higher specular band, and a tighter shadow; moving
 *   down toward `0` shifts the specular band and lengthens the shadow down-right.
 * - Horizontal: `normalized = 0` (left) is closest to the top-left light; moving
 *   right toward `1` lowers exposure and extends the cast shadow down-right.
 */
export function computeFaderLighting(
  normalized: number,
  orientation: HardwareFaderOrientation = 'vertical',
): FaderLighting {
  const n = clamp(normalized, 0, 1)
  // Screen-space travel offset from track center: [-1, 1]
  // Vertical: top (n=1) is y=-1 (toward light), bottom (n=0) is y=+1 (away).
  // Horizontal: left (n=0) is x=-1 (toward light), right (n=1) is x=+1 (away).
  const offsetX = orientation === 'horizontal' ? n * 2 - 1 : 0
  const offsetY = orientation === 'vertical' ? 1 - n * 2 : 0

  // Positive when cap is on the light-facing end of the track
  const towardLight = offsetX * FADER_LIGHT.x + offsetY * FADER_LIGHT.y
  const lightExposure = clamp(0.5 + towardLight * 0.45, 0.1, 0.95)

  // Specular band glides across the concave metallic saddle as cap travels
  const specularShift = -towardLight * 7.5

  const glintIntensity = 0.55 + lightExposure * 0.4
  const shadeIntensity = 0.62 - lightExposure * 0.24

  // Shadow extends further away from top-left light as cap moves away from it
  const distScale = 1 + (1 - lightExposure) * 0.55
  const shadowDx = -FADER_LIGHT.x * 3.2 * distScale
  const shadowDy = -FADER_LIGHT.y * 4.2 * distScale
  const shadowOpacity = 0.42 + (1 - lightExposure) * 0.22

  return {
    normalized: n,
    lightExposure,
    specularShift,
    glintIntensity,
    shadeIntensity,
    shadowDx,
    shadowDy,
    shadowOpacity,
  }
}
