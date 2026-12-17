/**
 * Personal-baseline posture & technique observer (PRD §6.5 T8, §12 Phase 7).
 *
 * Strictly worded as non-medical observations compared against the player's own
 * captured baseline. Off by default and independently toggleable.
 */
import type { Point3D, SmoothedLandmarks } from './types'

export interface PostureBaseline {
  /** Baseline fretting wrist flexion estimate in degrees. */
  wristBendDeg: number
  /** Baseline average shoulder vertical height (normalized y, smaller = higher). */
  shoulderY: number
  /** Baseline fretting finger extension ratio. */
  fingerExtension: number
  capturedAt: number
}

export interface PostureObservation {
  id: 'wrist' | 'shoulders' | 'fingerLift'
  message: string
}

export interface PostureSample {
  wristBendDeg: number | null
  shoulderY: number | null
  fingerExtension: number | null
}

function dist2D(a: Point3D, b: Point3D): number {
  return Math.hypot(a.x - b.x, a.y - b.y)
}

/** Extracts lightweight posture metrics from smoothed landmarks (never stores images). */
export function extractPostureSample(landmarks: SmoothedLandmarks): PostureSample {
  let wristBendDeg: number | null = null
  let fingerExtension: number | null = null

  const hand = landmarks.frettingHand
  if (hand && hand.length >= 21) {
    const wrist = hand[0]!
    const indexMcp = hand[5]!
    const middleMcp = hand[9]!
    const pinkyMcp = hand[17]!
    const palmSpan = Math.max(0.03, dist2D(wrist, middleMcp))

    // Approximate wrist flexion angle from wrist->middleMcp vs horizontal/knuckle line
    const dx = middleMcp.x - wrist.x
    const dy = middleMcp.y - wrist.y
    const angleRad = Math.atan2(Math.abs(dx), Math.max(0.01, Math.abs(dy)))
    wristBendDeg = Math.round((angleRad * 180) / Math.PI)

    // Average fingertip lift/extension relative to palm size
    const tips = [hand[8]!, hand[12]!, hand[16]!, hand[20]!]
    const avgTip = tips.reduce((acc, tip) => acc + dist2D(tip, wrist), 0) / (tips.length * palmSpan)
    const knuckleSpread = dist2D(indexMcp, pinkyMcp) / palmSpan
    fingerExtension = Number(((avgTip + knuckleSpread) * 0.5).toFixed(3))
  }

  let shoulderY: number | null = null
  if (landmarks.shoulders) {
    shoulderY = (landmarks.shoulders[0].y + landmarks.shoulders[1].y) * 0.5
  }

  return { wristBendDeg, shoulderY, fingerExtension }
}

/** Captures a personal baseline from the current smoothed landmarks. */
export function capturePostureBaseline(
  landmarks: SmoothedLandmarks,
  nowMs = Date.now(),
): PostureBaseline | null {
  const sample = extractPostureSample(landmarks)
  if (sample.wristBendDeg === null && sample.shoulderY === null) return null
  return {
    wristBendDeg: sample.wristBendDeg ?? 25,
    shoulderY: sample.shoulderY ?? 0.5,
    fingerExtension: sample.fingerExtension ?? 1.25,
    capturedAt: nowMs,
  }
}

/**
 * Compares the current posture sample against the player's own baseline and
 * returns gentle, non-medical observations (PRD §6.5 T8).
 */
export function evaluatePosture(
  landmarks: SmoothedLandmarks,
  baseline: PostureBaseline | null,
): PostureObservation[] {
  if (!baseline) return []
  const sample = extractPostureSample(landmarks)
  const observations: PostureObservation[] = []

  if (sample.wristBendDeg !== null && sample.wristBendDeg - baseline.wristBendDeg > 18) {
    observations.push({
      id: 'wrist',
      message: 'Your fretting wrist is bent more than your usual baseline.',
    })
  }

  // Smaller y is higher in camera frame (hunched/raised shoulders).
  if (sample.shoulderY !== null && baseline.shoulderY - sample.shoulderY > 0.045) {
    observations.push({
      id: 'shoulders',
      message: 'Your shoulders are raised higher than your resting baseline.',
    })
  }

  if (sample.fingerExtension !== null && sample.fingerExtension - baseline.fingerExtension > 0.35) {
    observations.push({
      id: 'fingerLift',
      message: 'Your fretting fingers are lifting further from the neck than usual.',
    })
  }

  return observations
}
