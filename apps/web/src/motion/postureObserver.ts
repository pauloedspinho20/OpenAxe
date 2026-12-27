/**
 * Personal-baseline posture & technique observer (PRD §6.5 T8, §12 Phase 7).
 *
 * Strictly worded as non-medical observations compared against the player's own
 * captured baseline. Off by default and independently toggleable.
 */
import type { Point3D, SmoothedLandmarks } from './types'

export interface PostureBaseline {
  /** Angle between the fretting forearm and hand, in degrees. Null when not seen. */
  wristBendDeg: number | null
  /** Average shoulder height (normalized y, smaller = higher). */
  shoulderY: number | null
  /** Fretting finger extension ratio. */
  fingerExtension: number | null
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

function dist2D(a: Point3D, b: Point3D, aspect: number): number {
  return Math.hypot((a.x - b.x) * aspect, a.y - b.y)
}

/** Extracts lightweight posture metrics from smoothed landmarks (never stores images). */
export function extractPostureSample(landmarks: SmoothedLandmarks, aspect = 1): PostureSample {
  let wristBendDeg: number | null = null
  let fingerExtension: number | null = null

  const hand = landmarks.frettingHand
  if (hand && hand.length >= 21) {
    const wrist = hand[0]!
    const indexMcp = hand[5]!
    const middleMcp = hand[9]!
    const pinkyMcp = hand[17]!
    const palmSpan = Math.max(0.03, dist2D(wrist, middleMcp, aspect))

    // The bend at the wrist needs the forearm's direction too: without the
    // elbow, a tilted arm would look like a bent wrist.
    const elbow = landmarks.frettingElbow
    if (elbow) {
      const forearm = Math.atan2(wrist.y - elbow.y, (wrist.x - elbow.x) * aspect)
      const palm = Math.atan2(middleMcp.y - wrist.y, (middleMcp.x - wrist.x) * aspect)
      const turn = Math.abs(palm - forearm)
      wristBendDeg = Math.round((Math.min(turn, 2 * Math.PI - turn) * 180) / Math.PI)
    }

    // Average fingertip lift/extension relative to palm size
    const tips = [hand[8]!, hand[12]!, hand[16]!, hand[20]!]
    const avgTip =
      tips.reduce((acc, tip) => acc + dist2D(tip, wrist, aspect), 0) / (tips.length * palmSpan)
    const knuckleSpread = dist2D(indexMcp, pinkyMcp, aspect) / palmSpan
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
  aspect = 1,
  nowMs = Date.now(),
): PostureBaseline | null {
  const sample = extractPostureSample(landmarks, aspect)
  if (sample.wristBendDeg === null && sample.shoulderY === null && sample.fingerExtension === null)
    return null
  // What wasn't seen stays unknown, so it is never compared with a made-up value.
  return { ...sample, capturedAt: nowMs }
}

/**
 * Compares the current posture sample against the player's own baseline and
 * returns gentle, non-medical observations (PRD §6.5 T8).
 */
export function evaluatePosture(
  landmarks: SmoothedLandmarks,
  baseline: PostureBaseline | null,
  aspect = 1,
): PostureObservation[] {
  if (!baseline) return []
  const sample = extractPostureSample(landmarks, aspect)
  const observations: PostureObservation[] = []
  const change = (key: keyof PostureSample): number | null => {
    const now = sample[key]
    const usual = baseline[key]
    return now === null || usual === null ? null : now - usual
  }
  const bend = change('wristBendDeg')
  const shoulder = change('shoulderY')
  const lift = change('fingerExtension')

  if (bend !== null && bend > 18) {
    observations.push({
      id: 'wrist',
      message: 'Your fretting wrist is bent more than your usual baseline.',
    })
  }

  // Smaller y is higher in camera frame (hunched/raised shoulders).
  if (shoulder !== null && shoulder < -0.045) {
    observations.push({
      id: 'shoulders',
      message: 'Your shoulders are raised higher than your resting baseline.',
    })
  }

  if (lift !== null && lift > 0.35) {
    observations.push({
      id: 'fingerLift',
      message: 'Your fretting fingers are lifting further from the neck than usual.',
    })
  }

  return observations
}
