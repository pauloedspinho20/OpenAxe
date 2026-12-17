import type { FeatureCalibration, MotionCalibrationMap, MotionFeatureId } from './types'

export const DEFAULT_REST_VALUES: Partial<Record<MotionFeatureId, number>> = {
  headYaw: 0.5,
  headPitch: 0.5,
  headRoll: 0.5,
  leanX: 0.5,
  shoulderTilt: 0.5,
  handX: 0.5,
  neckAngle: 0.5,
}

export function defaultRestFor(id: MotionFeatureId): number {
  return DEFAULT_REST_VALUES[id] ?? 0
}

/**
 * Maps a raw 0..1 signal through an optional personal range calibration (PRD §6.1 M6).
 */
export function applyCalibration(raw: number, cal: FeatureCalibration | undefined): number {
  const clamped = clamp01(raw)
  if (!cal) return clamped
  const span = cal.max - cal.min
  if (!Number.isFinite(span) || Math.abs(span) < 1e-4) return clamped
  return clamp01((clamped - cal.min) / span)
}

/**
 * Computes a neutral-center calibration from a short capture window of raw samples.
 */
export function buildCalibrationFromSamples(
  samples: Partial<Record<MotionFeatureId, number[]>>,
): MotionCalibrationMap {
  const result: MotionCalibrationMap = {}
  for (const [key, values] of Object.entries(samples) as Array<[MotionFeatureId, number[]]>) {
    if (!values || values.length < 3) continue
    let min = Infinity
    let max = -Infinity
    let sum = 0
    for (const v of values) {
      if (v < min) min = v
      if (v > max) max = v
      sum += v
    }
    const mean = sum / values.length
    // Only store calibration if the user actually moved through a meaningful span.
    if (max - min >= 0.08) {
      result[key] = {
        min: clamp01(min),
        max: clamp01(max),
        rest: clamp01(mean),
      }
    }
  }
  return result
}

export function clamp01(v: number): number {
  if (!Number.isFinite(v)) return 0
  return v < 0 ? 0 : v > 1 ? 1 : v
}
