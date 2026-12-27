import { emptyMotionFeatures } from './features'
import { MOTION_FEATURE_IDS } from './types'
import type {
  FeatureCalibration,
  MotionCalibrationMap,
  MotionFeatureId,
  MotionFeatures,
} from './types'

export const DEFAULT_REST_VALUES: Partial<Record<MotionFeatureId, number>> = {
  headYaw: 0.5,
  headPitch: 0.5,
  headRoll: 0.5,
  leanX: 0.5,
  shoulderTilt: 0.5,
  handX: 0.5,
  neckAngle: 0.5,
}

/**
 * Signals with a neutral middle (head straight, sitting upright): 0.5 is "no
 * movement" and they go both ways from there.
 */
export const CENTERED_FEATURES: ReadonlySet<MotionFeatureId> = new Set([
  'headYaw',
  'headPitch',
  'headRoll',
  'leanX',
  'shoulderTilt',
  'neckAngle',
])

export function defaultRestFor(id: MotionFeatureId): number {
  return DEFAULT_REST_VALUES[id] ?? 0
}

/**
 * Maps a raw 0..1 signal through an optional personal range calibration (PRD §6.1 M6).
 * With `centered`, the player's own rest position lands on 0.5 even when they
 * move further to one side than to the other.
 */
export function applyCalibration(
  raw: number,
  cal: FeatureCalibration | undefined,
  centered = false,
): number {
  const clamped = clamp01(raw)
  if (!cal) return clamped
  const span = cal.max - cal.min
  if (!Number.isFinite(span) || Math.abs(span) < 1e-4) return clamped
  if (centered && cal.rest - cal.min > 1e-3 && cal.max - cal.rest > 1e-3) {
    return clamped <= cal.rest
      ? clamp01((0.5 * (clamped - cal.min)) / (cal.rest - cal.min))
      : clamp01(0.5 + (0.5 * (clamped - cal.rest)) / (cal.max - cal.rest))
  }
  return clamp01((clamped - cal.min) / span)
}

/** Every signal with nobody in view: centred ones in the middle, the rest at 0. */
export function restMotionFeatures(): MotionFeatures {
  const out = emptyMotionFeatures()
  for (const id of MOTION_FEATURE_IDS) out[id] = defaultRestFor(id)
  return out
}

/** Where a feature settles when it is not tracked, in calibrated 0..1 units. */
export function restValueFor(id: MotionFeatureId, cal: FeatureCalibration | undefined): number {
  if (!cal || CENTERED_FEATURES.has(id)) return defaultRestFor(id)
  return applyCalibration(cal.rest, cal)
}

/** Signals with a range worth learning; speeds and impulses have none. */
export const CALIBRATABLE_FEATURES: readonly MotionFeatureId[] = [
  'headYaw',
  'headPitch',
  'headRoll',
  'mouthOpen',
  'browRaise',
  'leanX',
  'leanForward',
  'shoulderTilt',
  'strumHeight',
  'fretHandPosition',
  'fretHandSpread',
  'neckAngle',
  'handHeight',
  'handX',
  'pinch',
  'handOpen',
]

/**
 * Learns a personal range from a short capture of raw samples. The capture
 * starts with the player at rest, so the first samples give the rest position.
 */
export function buildCalibrationFromSamples(
  samples: Partial<Record<MotionFeatureId, number[]>>,
): MotionCalibrationMap {
  const result: MotionCalibrationMap = {}
  for (const [key, values] of Object.entries(samples) as Array<[MotionFeatureId, number[]]>) {
    if (!values || values.length < 3) continue
    let min = Infinity
    let max = -Infinity
    for (const v of values) {
      if (v < min) min = v
      if (v > max) max = v
    }
    const still = values.slice(0, Math.max(1, Math.min(15, Math.floor(values.length / 4))))
    const rest = still.reduce((sum, v) => sum + v, 0) / still.length
    // Only store calibration if the user actually moved through a meaningful span.
    if (max - min >= 0.08) {
      result[key] = {
        min: clamp01(min),
        max: clamp01(max),
        rest: clamp01(rest),
      }
    }
  }
  return result
}

export function clamp01(v: number): number {
  if (!Number.isFinite(v)) return 0
  return v < 0 ? 0 : v > 1 ? 1 : v
}
