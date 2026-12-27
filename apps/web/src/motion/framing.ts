import type { VisionFrame, VisionTask } from './types'

/** `good` is an answer too: until the first checks agree there is none. */
export type FramingHint = 'good' | 'tooDark' | 'notSeen' | 'tooClose' | 'tooFar' | 'handsHidden'

export const FRAMING_HINT_TEXT: Record<FramingHint, string> = {
  good: 'The camera can see you well.',
  tooDark: 'The picture is too dark. Add a light in front of you.',
  notSeen: "The camera can't see you. Sit in the middle of the picture.",
  tooClose: 'You are very close. Move back a little.',
  tooFar: 'You are far away. Move closer to the camera.',
  handsHidden: 'Your hands are out of view. Move back or tilt the camera down.',
}

/** How often the picture is checked; tracking itself runs far faster. */
export const FRAMING_INTERVAL_MS = 500
/** Checks in a row before a hint changes, so a passing hand doesn't make one. */
const CHECKS_TO_CHANGE = 4

// Sizes are shares of the picture's width. At the 0.6-1.5 m a webcam is used
// from, shoulders take about 0.2-0.5 of it and a face about 0.07-0.2.
const SHOULDERS = { near: 0.68, far: 0.15 }
const FACE = { near: 0.34, far: 0.055 }
/** Mean brightness, 0..255. Auto-exposure keeps an ordinary room above 70. */
const DARK = 32
/** Dim enough to be the likely reason when nobody is found. */
const DIM = 60

function widthOf(points: readonly { x: number }[]): number {
  let min = Infinity
  let max = -Infinity
  for (const p of points) {
    if (p.x < min) min = p.x
    if (p.x > max) max = p.x
  }
  return max > min ? max - min : 0
}

/** What the player could do to be tracked better, or `good`. */
export function framingHint(
  frame: VisionFrame,
  /** Mean brightness 0..255, or null when it couldn't be measured. */
  brightness: number | null,
  tasks: readonly VisionTask[],
): FramingHint {
  const seen = frame.hands.length > 0 || frame.face !== null || frame.pose !== null
  if (brightness !== null && brightness < (seen ? DARK : DIM)) return 'tooDark'
  if (!seen) return 'notSeen'

  const left = frame.pose?.landmarks[11]
  const right = frame.pose?.landmarks[12]
  const face = frame.face ? widthOf(frame.face.landmarks) : 0
  // The face first: shoulders look narrow when the player sits at an angle.
  if (face > 0) {
    if (face > FACE.near) return 'tooClose'
    if (face < FACE.far) return 'tooFar'
  } else if (left && right) {
    const shoulders = Math.abs(left.x - right.x)
    if (shoulders > SHOULDERS.near) return 'tooClose'
    if (shoulders < SHOULDERS.far) return 'tooFar'
  }
  if (tasks.includes('hands') && frame.hands.length === 0) return 'handsHidden'
  return 'good'
}

/** Holds a hint steady: it changes only after several checks agree. */
export class FramingMonitor {
  private current: FramingHint | null = null
  private candidate: FramingHint | null = null
  private count = 0

  update(next: FramingHint): FramingHint | null {
    if (next !== this.candidate) {
      this.candidate = next
      this.count = 0
    }
    if (++this.count >= CHECKS_TO_CHANGE) this.current = next
    return this.current
  }

  reset(): void {
    this.current = null
    this.candidate = null
    this.count = 0
  }
}

/** Mean brightness (0..255) of a small RGBA picture. */
export function meanBrightness(rgba: ArrayLike<number>): number {
  let sum = 0
  const pixels = Math.floor(rgba.length / 4)
  for (let i = 0; i < pixels; i++) {
    sum += 0.2126 * rgba[i * 4]! + 0.7152 * rgba[i * 4 + 1]! + 0.0722 * rgba[i * 4 + 2]!
  }
  return pixels > 0 ? sum / pixels : 0
}
