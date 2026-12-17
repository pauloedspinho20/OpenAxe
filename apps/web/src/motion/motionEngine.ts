import {
  applyCalibration,
  CENTERED_FEATURES,
  clamp01,
  defaultRestFor,
  restMotionFeatures,
  restValueFor,
} from './calibration'
import { emptyMotionFeatures } from './features'
import { emptyGestureStates, GestureDetector } from './gestures'
import { NodDetector } from './nodDetector'
import { OneEuroFilter, OneEuroFilter3D } from './oneEuroFilter'
import {
  MOTION_FEATURE_IDS,
  type HandLandmarks,
  type LostTrackingBehavior,
  type MotionCalibrationMap,
  type MotionEngineOptions,
  type MotionFeatureId,
  type MotionFeatures,
  type MotionFrame,
  type Point3D,
  type SmoothedLandmarks,
  type VisionFrame,
} from './types'

const LOST_EASE_TAU_SEC = 0.25

/** Distance in units of the image height (x is normalized by the width). */
function dist2D(a: Point3D, b: Point3D, aspect: number): number {
  return Math.hypot((a.x - b.x) * aspect, a.y - b.y)
}

const NO_LANDMARKS: Readonly<SmoothedLandmarks> = {
  frettingHand: null,
  frettingElbow: null,
  pickingHand: null,
  headCenter: null,
  shoulders: null,
}

/** One filter per hand point; starts over when the hand comes back. */
class HandFilter {
  private filters: OneEuroFilter3D[] = []

  reset(): void {
    this.filters = []
  }

  filter(points: readonly Point3D[], tSec: number): Point3D[] {
    return points.map((p, i) => (this.filters[i] ??= new OneEuroFilter3D(2, 0.8)).filter(p, tSec))
  }
}

function assignHandRoles(
  hands: HandLandmarks[],
  leftHanded: boolean,
): { fretting: HandLandmarks | null; picking: HandLandmarks | null } {
  if (hands.length === 0) return { fretting: null, picking: null }
  // Right-handed player: Left hand frets, Right hand picks. Left-handed flips.
  const frettingSide: 'Left' | 'Right' = leftHanded ? 'Right' : 'Left'
  const pickingSide: 'Left' | 'Right' = leftHanded ? 'Left' : 'Right'

  let fretting = hands.find((h) => h.handedness === frettingSide) ?? null
  let picking = hands.find((h) => h.handedness === pickingSide) ?? null

  // If two hands came back with identical handedness, split by x position.
  if (hands.length >= 2 && (!fretting || !picking)) {
    const sorted = [...hands].sort(
      (a, b) => (a.landmarks[0]?.x ?? 0.5) - (b.landmarks[0]?.x ?? 0.5),
    )
    fretting = leftHanded ? sorted[0]! : sorted[sorted.length - 1]!
    picking = leftHanded ? sorted[sorted.length - 1]! : sorted[0]!
  }
  return { fretting, picking }
}

/**
 * Pure, camera-free motion engine (PRD §9).
 * Converts backend-agnostic `VisionFrame` sequences into calibrated, One-Euro-filtered
 * 0..1 motion features, discrete gestures, and smoothed landmarks.
 * Deterministic when fed recorded landmarks in tests.
 */
export class MotionEngine {
  private leftHanded: boolean
  private lostBehavior: LostTrackingBehavior
  private calibration: MotionCalibrationMap
  private readonly filters: Record<MotionFeatureId, OneEuroFilter>
  private readonly gestures: GestureDetector
  private readonly headFilter = new OneEuroFilter3D(1.5, 0.5)
  private readonly shoulderFilters: [OneEuroFilter3D, OneEuroFilter3D] = [
    new OneEuroFilter3D(1.2, 0.4),
    new OneEuroFilter3D(1.2, 0.4),
  ]

  private lastTimestampMs: number | null = null
  private currentValues: MotionFeatures = restMotionFeatures()
  private prevHead: { yaw: number; pitch: number; roll: number } | null = null
  private readonly nods = new NodDetector()
  private readonly frettingFilter = new HandFilter()
  private readonly pickingFilter = new HandFilter()
  private readonly elbowFilter = new OneEuroFilter3D(1.2, 0.4)
  private raw: Partial<Record<MotionFeatureId, number>> = {}
  private nodDecay = 0
  private prevPickingY: number | null = null
  private prevBodyCenter: Point3D | null = null
  private prevGuitarCenter: Point3D | null = null
  private lastLandmarks: SmoothedLandmarks = { ...NO_LANDMARKS }

  constructor(options: MotionEngineOptions = {}) {
    this.leftHanded = options.leftHanded ?? false
    this.lostBehavior = options.lostBehavior ?? 'rest'
    this.calibration = options.calibration ?? {}
    this.gestures = new GestureDetector({
      ...(options.holdMs !== undefined ? { holdMs: options.holdMs } : {}),
      ...(options.cooldownMs !== undefined ? { cooldownMs: options.cooldownMs } : {}),
    })
    this.filters = {} as Record<MotionFeatureId, OneEuroFilter>
    for (const id of MOTION_FEATURE_IDS) {
      this.filters[id] = new OneEuroFilter(1.2, 0.5)
      this.currentValues[id] = defaultRestFor(id)
    }
  }

  configure(options: MotionEngineOptions): void {
    if (options.leftHanded !== undefined) this.leftHanded = options.leftHanded
    if (options.lostBehavior !== undefined) this.lostBehavior = options.lostBehavior
    if (options.calibration !== undefined) this.calibration = options.calibration
    if (options.holdMs !== undefined || options.cooldownMs !== undefined) {
      this.gestures.configure({
        ...(options.holdMs !== undefined ? { holdMs: options.holdMs } : {}),
        ...(options.cooldownMs !== undefined ? { cooldownMs: options.cooldownMs } : {}),
      })
    }
  }

  reset(): void {
    this.lastTimestampMs = null
    this.prevHead = null
    this.nods.reset()
    this.frettingFilter.reset()
    this.pickingFilter.reset()
    this.elbowFilter.reset()
    this.raw = {}
    this.nodDecay = 0
    this.prevPickingY = null
    this.prevBodyCenter = null
    this.prevGuitarCenter = null
    this.headFilter.reset()
    this.shoulderFilters[0].reset()
    this.shoulderFilters[1].reset()
    this.gestures.reset()
    this.lastLandmarks = { ...NO_LANDMARKS }
    for (const id of MOTION_FEATURE_IDS) {
      const rest = defaultRestFor(id)
      this.filters[id].reset(rest)
      this.currentValues[id] = rest
    }
  }

  /** The last frame's signals before calibration, for learning a range. */
  get rawFeatures(): Readonly<Partial<Record<MotionFeatureId, number>>> {
    return this.raw
  }

  /** Produces a resting frame when camera is off (PRD §6.3 V2). */
  emptyFrame(timestampMs = 0): MotionFrame {
    const features = emptyMotionFeatures()
    for (const id of MOTION_FEATURE_IDS) {
      features[id] = 0
    }
    return {
      timestampMs,
      active: false,
      confidence: 0,
      frettingScore: 0,
      aspect: 1,
      features,
      gestures: emptyGestureStates(),
      landmarks: { ...NO_LANDMARKS },
    }
  }

  process(frame: VisionFrame): MotionFrame {
    const tMs = frame.timestampMs
    const tSec = tMs / 1000
    const dt =
      this.lastTimestampMs !== null
        ? Math.max(1 / 240, (tMs - this.lastTimestampMs) / 1000)
        : 1 / 30
    this.lastTimestampMs = tMs

    const aspect = frame.aspect ?? 1

    const raw: Partial<Record<MotionFeatureId, number>> = {}
    const { fretting, picking } = assignHandRoles(frame.hands, this.leftHanded)

    // ── Head & Face ──────────────────────────────────────────────────────────
    let headNodImpulse = 0
    if (frame.face && frame.face.score > 0.2) {
      const { yaw, pitch, roll, blendshapes, landmarks } = frame.face
      // About [-0.65..0.65] rad to 0..1. Left to right and down to up as the
      // player means them: the picture isn't mirrored, so its x runs the other
      // way, and the face model's pitch grows downwards.
      raw.headYaw = clamp01(0.5 - yaw / 1.3)
      raw.headPitch = clamp01(0.5 - pitch / 1.1)
      raw.headRoll = clamp01(0.5 + roll / 1.1)

      if (this.prevHead) {
        const dYaw = Math.abs(yaw - this.prevHead.yaw) / dt
        const dPitch = (pitch - this.prevHead.pitch) / dt
        const dRoll = Math.abs(roll - this.prevHead.roll) / dt
        raw.headMotion = clamp01((dYaw + Math.abs(dPitch) + dRoll) / 4.5)
      } else {
        raw.headMotion = 0
      }
      this.nodDecay = this.nods.update(pitch, tMs) ? 1 : Math.max(0, this.nodDecay - dt * 3.5)
      headNodImpulse = this.nodDecay
      raw.headNod = headNodImpulse
      this.prevHead = { yaw, pitch, roll }

      raw.mouthOpen = clamp01(blendshapes.jawOpen ?? 0)
      const browUp =
        ((blendshapes.browInnerUp ?? 0) +
          (blendshapes.browOuterUpLeft ?? 0) +
          (blendshapes.browOuterUpRight ?? 0)) /
        3
      raw.browRaise = clamp01(browUp)

      const nose = landmarks[1] ?? landmarks[0]
      if (nose) {
        this.lastLandmarks.headCenter = this.headFilter.filter(nose, tSec)
      }
    } else {
      this.prevHead = null
      this.nods.reset()
      this.headFilter.reset()
      this.nodDecay = Math.max(0, this.nodDecay - dt * 3.5)
      this.lastLandmarks.headCenter = null
    }

    // ── Upper Body (Pose) ────────────────────────────────────────────────────
    if (frame.pose && frame.pose.score > 0.2 && frame.pose.landmarks.length >= 13) {
      const leftShoulder = frame.pose.landmarks[11]!
      const rightShoulder = frame.pose.landmarks[12]!
      const midX = (leftShoulder.x + rightShoulder.x) * 0.5
      const midY = (leftShoulder.y + rightShoulder.y) * 0.5
      const shoulderSpan = dist2D(leftShoulder, rightShoulder, aspect) / aspect

      raw.leanX = clamp01(1 - midX)
      // Wider apparent shoulder span means closer to camera (typical seated range 0.22..0.55)
      raw.leanForward = clamp01((shoulderSpan - 0.2) / 0.35)
      raw.shoulderTilt = clamp01(0.5 + (leftShoulder.y - rightShoulder.y) * 2.5)

      const center: Point3D = { x: midX, y: midY, z: (leftShoulder.z + rightShoulder.z) * 0.5 }
      if (this.prevBodyCenter) {
        const speed = dist2D(center, this.prevBodyCenter, aspect) / aspect / dt
        raw.bodyMotion = clamp01(speed / 1.5)
      } else {
        raw.bodyMotion = 0
      }
      this.prevBodyCenter = center

      this.lastLandmarks.shoulders = [
        this.shoulderFilters[0].filter(leftShoulder, tSec),
        this.shoulderFilters[1].filter(rightShoulder, tSec),
      ]
      // 13 = left elbow, 14 = right elbow.
      const elbow = frame.pose.landmarks[this.leftHanded ? 14 : 13]
      this.lastLandmarks.frettingElbow =
        elbow && (elbow.visibility ?? 1) >= 0.5 ? this.elbowFilter.filter(elbow, tSec) : null
    } else {
      this.prevBodyCenter = null
      this.lastLandmarks.shoulders = null
      this.lastLandmarks.frettingElbow = null
    }

    // ── Hands (Fretting, Picking, Free Hand, Guitar) ─────────────────────────
    if (picking && picking.landmarks.length >= 21) {
      const wrist = picking.landmarks[0]!
      raw.strumHeight = clamp01(1 - wrist.y)
      if (this.prevPickingY !== null) {
        const vy = Math.abs(wrist.y - this.prevPickingY) / dt
        raw.strumSpeed = clamp01(vy / 2.2)
      } else {
        raw.strumSpeed = 0
      }
      this.prevPickingY = wrist.y
      this.lastLandmarks.pickingHand = this.pickingFilter.filter(picking.landmarks, tSec)
    } else {
      this.prevPickingY = null
      this.lastLandmarks.pickingHand = null
      this.pickingFilter.reset()
    }

    if (fretting && fretting.landmarks.length >= 21) {
      const wrist = fretting.landmarks[0]!
      const indexTip = fretting.landmarks[8]!
      const pinkyTip = fretting.landmarks[20]!
      // 0 at the nut, rising towards the body. The nut is at the right of the
      // picture for a right-handed player.
      raw.fretHandPosition = clamp01(this.leftHanded ? wrist.x : 1 - wrist.x)
      raw.fretHandSpread = clamp01((dist2D(indexTip, pinkyTip, aspect) - 0.06) / 0.3)
      this.lastLandmarks.frettingHand = this.frettingFilter.filter(fretting.landmarks, tSec)
    } else {
      this.lastLandmarks.frettingHand = null
      this.frettingFilter.reset()
    }

    // Primary hand (prefer highest visible hand for free-hand features)
    const primaryHand =
      frame.hands.length > 0
        ? frame.hands.reduce((best, h) =>
            (h.landmarks[0]?.y ?? 1) < (best.landmarks[0]?.y ?? 1) ? h : best,
          )
        : null

    if (primaryHand && primaryHand.landmarks.length >= 21) {
      const lm = primaryHand.landmarks
      const wrist = lm[0]!
      const thumbTip = lm[4]!
      const indexTip = lm[8]!
      const middleMcp = lm[9]!
      const palmSize = Math.max(0.03, dist2D(wrist, middleMcp, aspect))

      raw.handHeight = clamp01(1 - wrist.y)
      raw.handX = clamp01(1 - wrist.x)
      // Pinch: 1 when thumb & index tips touch, 0 when >= 1.2 * palmSize apart
      const pinchRatio = dist2D(thumbTip, indexTip, aspect) / palmSize
      raw.pinch = clamp01(1 - (pinchRatio - 0.18) / 1.0)

      // Openness: average tip-to-wrist distance relative to palm size
      const avgTip =
        (dist2D(lm[8]!, wrist, aspect) +
          dist2D(lm[12]!, wrist, aspect) +
          dist2D(lm[16]!, wrist, aspect) +
          dist2D(lm[20]!, wrist, aspect)) /
        4
      raw.handOpen = clamp01((avgTip / palmSize - 0.9) / 1.1)
    }

    // Guitar geometry proxy from fretting + picking wrists
    if (fretting && picking && fretting.landmarks[0] && picking.landmarks[0]) {
      const fw = fretting.landmarks[0]!
      const pw = picking.landmarks[0]!
      const dy = pw.y - fw.y // positive when fretting hand is higher (neck raised)
      const dx = Math.max(0.05, Math.abs(pw.x - fw.x) * aspect)
      const angle = Math.atan2(dy, dx) // ~[-0.9..0.9] rad
      raw.neckAngle = clamp01(0.5 + angle / 1.4)

      const gCenter: Point3D = { x: (fw.x + pw.x) * 0.5, y: (fw.y + pw.y) * 0.5, z: 0 }
      if (this.prevGuitarCenter) {
        raw.guitarMotion = clamp01(
          dist2D(gCenter, this.prevGuitarCenter, aspect) / aspect / dt / 1.5,
        )
      } else {
        raw.guitarMotion = 0
      }
      this.prevGuitarCenter = gCenter
    } else {
      this.prevGuitarCenter = null
    }

    // Presence: max confidence across detected targets
    const confidence = clamp01(
      Math.max(frame.face?.score ?? 0, frame.pose?.score ?? 0, ...frame.hands.map((h) => h.score)),
    )
    raw.presence = confidence

    // ── Filtering, calibration, and smooth lost-tracking easing (M6, M8) ────
    this.raw = raw
    const features = emptyMotionFeatures()
    const easeAlpha = 1 - Math.exp(-dt / LOST_EASE_TAU_SEC)

    for (const id of MOTION_FEATURE_IDS) {
      const value = raw[id]
      if (value !== undefined) {
        const calibrated = applyCalibration(value, this.calibration[id], CENTERED_FEATURES.has(id))
        const filtered = clamp01(this.filters[id].filter(calibrated, tSec))
        this.currentValues[id] = filtered
        features[id] = filtered
      } else if (this.lostBehavior === 'hold') {
        features[id] = this.currentValues[id]
      } else {
        // Ease smoothly toward resting value — never jumps (M8).
        const rest = restValueFor(id, this.calibration[id])
        const next = this.currentValues[id] + (rest - this.currentValues[id]) * easeAlpha
        this.currentValues[id] = clamp01(next)
        this.filters[id].reset(this.currentValues[id])
        features[id] = this.currentValues[id]
      }
    }

    const gestures = this.gestures.update(tMs, frame.hands, headNodImpulse, fretting)

    return {
      timestampMs: tMs,
      active: true,
      confidence,
      frettingScore: fretting?.score ?? 0,
      aspect,
      features,
      gestures,
      landmarks: { ...this.lastLandmarks },
    }
  }
}
