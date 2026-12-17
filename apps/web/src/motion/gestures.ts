import type { GestureId, GestureState, HandLandmarks, Point3D } from './types'

export const GESTURE_LABELS: Record<GestureId, string> = {
  openPalm: 'Open Palm',
  fist: 'Fist',
  point: 'Point',
  headNod: 'Head Nod',
  raisedHand: 'Raised Hand',
}

export const GESTURE_IDS: readonly GestureId[] = [
  'openPalm',
  'fist',
  'point',
  'headNod',
  'raisedHand',
]

export interface GestureDetectorOptions {
  /** Minimum hold duration (ms) before a static pose fires (PRD §6.1 M7). */
  holdMs?: number
  /** Cooldown (ms) after firing before the same gesture can fire again. */
  cooldownMs?: number
}

interface InternalSlot {
  holdStartMs: number | null
  lastTriggeredMs: number
  consumedWhileHeld: boolean
}

function dist2D(a: Point3D, b: Point3D): number {
  return Math.hypot(a.x - b.x, a.y - b.y)
}

function isFingerExtended(lm: Point3D[], tipIdx: number, pipIdx: number): boolean {
  const wrist = lm[0]
  const tip = lm[tipIdx]
  const pip = lm[pipIdx]
  if (!wrist || !tip || !pip) return false
  return dist2D(tip, wrist) > dist2D(pip, wrist) * 1.12
}

function countExtendedFingers(hand: HandLandmarks): {
  index: boolean
  middle: boolean
  ring: boolean
  pinky: boolean
  count: number
} {
  const lm = hand.landmarks
  const index = isFingerExtended(lm, 8, 6)
  const middle = isFingerExtended(lm, 12, 10)
  const ring = isFingerExtended(lm, 16, 14)
  const pinky = isFingerExtended(lm, 20, 18)
  const count = Number(index) + Number(middle) + Number(ring) + Number(pinky)
  return { index, middle, ring, pinky, count }
}

/** Wrist height (0 = top of the picture) a hand has to be above to make a pose. */
const POSE_MAX_Y = 0.55
const RAISED_MAX_Y = 0.32

/**
 * Discrete gesture detector with hold-time progress and cooldown (PRD §6.1 M7).
 *
 * Normal playing must never trigger it: a fretting hand is curled (a fist) or
 * stretched (an open palm) all the time, so that hand only counts when raised
 * well clear of the neck, and any hand has to be in the upper half.
 */
export class GestureDetector {
  private holdMs: number
  private cooldownMs: number
  private slots: Record<GestureId, InternalSlot>

  constructor(options: GestureDetectorOptions = {}) {
    this.holdMs = options.holdMs ?? 550
    this.cooldownMs = options.cooldownMs ?? 1200
    this.slots = createEmptySlots()
  }

  configure(options: GestureDetectorOptions): void {
    if (options.holdMs !== undefined) this.holdMs = Math.max(100, options.holdMs)
    if (options.cooldownMs !== undefined) this.cooldownMs = Math.max(200, options.cooldownMs)
  }

  reset(): void {
    this.slots = createEmptySlots()
  }

  update(
    timestampMs: number,
    hands: HandLandmarks[],
    headNodImpulse: number,
    frettingHand: HandLandmarks | null = null,
  ): Record<GestureId, GestureState> {
    const rawActive: Record<GestureId, boolean> = {
      openPalm: false,
      fist: false,
      point: false,
      headNod: headNodImpulse >= 0.7,
      raisedHand: false,
    }

    for (const hand of hands) {
      if (hand.score < 0.55 || hand.landmarks.length < 21) continue
      const wrist = hand.landmarks[0]!
      // A raised hand is usually an open one; it must not also fire openPalm.
      if (wrist.y < RAISED_MAX_Y) {
        rawActive.raisedHand = true
        continue
      }
      if (hand === frettingHand || wrist.y >= POSE_MAX_Y) continue
      const fingers = countExtendedFingers(hand)
      if (fingers.count === 4) rawActive.openPalm = true
      else if (fingers.count === 0) rawActive.fist = true
      else if (fingers.count === 1 && fingers.index) rawActive.point = true
    }

    const out = {} as Record<GestureId, GestureState>
    for (const id of GESTURE_IDS) {
      const slot = this.slots[id]
      const active = rawActive[id]
      // Head nod is an impulse gesture; static hand poses require the full hold duration.
      const requiredHold = id === 'headNod' ? 0 : this.holdMs
      let progress = 0
      let triggered = false

      if (!active) {
        slot.holdStartMs = null
        slot.consumedWhileHeld = false
      } else if (timestampMs - slot.lastTriggeredMs < this.cooldownMs) {
        // Cooling down — never re-trigger.
        slot.holdStartMs = null
        progress = 0
      } else if (!slot.consumedWhileHeld) {
        if (slot.holdStartMs === null) slot.holdStartMs = timestampMs
        const elapsed = Math.max(0, timestampMs - slot.holdStartMs)
        progress = requiredHold === 0 ? 1 : Math.min(1, elapsed / requiredHold)
        if (elapsed >= requiredHold) {
          triggered = true
          slot.lastTriggeredMs = timestampMs
          slot.consumedWhileHeld = true
          progress = 1
        }
      } else {
        progress = 1
      }

      out[id] = {
        id,
        label: GESTURE_LABELS[id],
        active,
        progress,
        triggered,
        lastTriggeredMs: slot.lastTriggeredMs,
      }
    }
    return out
  }
}

function createEmptySlots(): Record<GestureId, InternalSlot> {
  return {
    openPalm: { holdStartMs: null, lastTriggeredMs: -Infinity, consumedWhileHeld: false },
    fist: { holdStartMs: null, lastTriggeredMs: -Infinity, consumedWhileHeld: false },
    point: { holdStartMs: null, lastTriggeredMs: -Infinity, consumedWhileHeld: false },
    headNod: { holdStartMs: null, lastTriggeredMs: -Infinity, consumedWhileHeld: false },
    raisedHand: { holdStartMs: null, lastTriggeredMs: -Infinity, consumedWhileHeld: false },
  }
}

export function emptyGestureStates(): Record<GestureId, GestureState> {
  const out = {} as Record<GestureId, GestureState>
  for (const id of GESTURE_IDS) {
    out[id] = {
      id,
      label: GESTURE_LABELS[id],
      active: false,
      progress: 0,
      triggered: false,
      lastTriggeredMs: -Infinity,
    }
  }
  return out
}
