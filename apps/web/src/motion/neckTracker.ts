import type { Point3D } from './types'

export interface Point2D {
  x: number
  y: number
}

/** Four corners defining the flat fretboard rectangle between nut and 12th fret (PRD §6.5 T1). */
export interface NeckCorners {
  nutLow: Point2D
  nutHigh: Point2D
  fret12Low: Point2D
  fret12High: Point2D
}

export interface NeckCalibration {
  corners: NeckCorners
  stringCount: number
  maxFrets: number
  calibratedAt: number
  source: 'manual' | 'auto'
}

export interface ProjectedFingertip {
  /** 1=index, 2=middle, 3=ring, 4=pinky. */
  finger: 1 | 2 | 3 | 4
  /** 1-based string number (1 = lowest string, matching FretNeck / NeckHighlight). */
  string: number
  /** 0 = open/nut, 1..24 = fret number. */
  fret: number
  confidence: number
  inBounds: boolean
  u: number
  v: number
}

/** 3x3 row-major homography matrix. */
export type Matrix3 = [number, number, number, number, number, number, number, number, number]

/**
 * Equal-temperament distance from the nut to fret `n`, normalized so fret 12 = 1.0
 * (PRD §9 "Reading the neck": d(n) = 1 - 2^(-n/12), d(12) = 0.5).
 */
export function fretToU(fret: number): number {
  return (1 - Math.pow(2, -fret / 12)) * 2
}

/** Inverse of `fretToU`: normalized neck coordinate `u` -> continuous fret number. */
export function uToFret(u: number): number {
  const frac = Math.min(0.95, Math.max(0, u * 0.5))
  return -12 * Math.log2(1 - frac)
}

/**
 * Computes a 3x3 planar homography mapping 4 source points -> 4 destination points
 * via 8x8 Gaussian elimination with partial pivoting (pure TS, zero deps).
 */
export function computeHomography(
  src: readonly [Point2D, Point2D, Point2D, Point2D],
  dst: readonly [Point2D, Point2D, Point2D, Point2D],
): Matrix3 | null {
  const A: number[][] = []
  const b: number[] = []
  for (let i = 0; i < 4; i++) {
    const { x, y } = src[i]!
    const { x: u, y: v } = dst[i]!
    A.push([x, y, 1, 0, 0, 0, -u * x, -u * y])
    b.push(u)
    A.push([0, 0, 0, x, y, 1, -v * x, -v * y])
    b.push(v)
  }

  const n = 8
  for (let col = 0; col < n; col++) {
    let pivot = col
    for (let row = col + 1; row < n; row++) {
      if (Math.abs(A[row]![col]!) > Math.abs(A[pivot]![col]!)) pivot = row
    }
    if (Math.abs(A[pivot]![col]!) < 1e-10) return null
    if (pivot !== col) {
      ;[A[col], A[pivot]] = [A[pivot]!, A[col]!]
      ;[b[col], b[pivot]] = [b[pivot]!, b[col]!]
    }
    const diag = A[col]![col]!
    for (let j = col; j < n; j++) A[col]![j]! /= diag
    b[col]! /= diag
    for (let row = 0; row < n; row++) {
      if (row === col) continue
      const factor = A[row]![col]!
      for (let j = col; j < n; j++) A[row]![j]! -= factor * A[col]![j]!
      b[row]! -= factor * b[col]!
    }
  }

  return [b[0]!, b[1]!, b[2]!, b[3]!, b[4]!, b[5]!, b[6]!, b[7]!, 1]
}

export function applyHomography(H: Matrix3, pt: Point2D): Point2D {
  const w = H[6] * pt.x + H[7] * pt.y + H[8]
  if (Math.abs(w) < 1e-10) return { x: 0, y: 0 }
  return {
    x: (H[0] * pt.x + H[1] * pt.y + H[2]) / w,
    y: (H[3] * pt.x + H[4] * pt.y + H[5]) / w,
  }
}

const UNIT_NECK_QUAD: readonly [Point2D, Point2D, Point2D, Point2D] = [
  { x: 0, y: 0 }, // nutLow (fret 0, string 1)
  { x: 0, y: 1 }, // nutHigh (fret 0, top string)
  { x: 1, y: 0 }, // fret12Low (fret 12, string 1)
  { x: 1, y: 1 }, // fret12High (fret 12, top string)
]

export function imageToNeckHomography(corners: NeckCorners): Matrix3 | null {
  return computeHomography(
    [corners.nutLow, corners.nutHigh, corners.fret12Low, corners.fret12High],
    UNIT_NECK_QUAD,
  )
}

export function neckToImageHomography(corners: NeckCorners): Matrix3 | null {
  return computeHomography(UNIT_NECK_QUAD, [
    corners.nutLow,
    corners.nutHigh,
    corners.fret12Low,
    corners.fret12High,
  ])
}

/**
 * Generates fret line segments in normalized camera image coordinates so the setup
 * preview can draw the frets over the neck for visual confirmation (PRD §6.5 T1).
 */
export function buildFretOverlayLines(
  calibration: NeckCalibration,
): Array<{ fret: number; a: Point2D; b: Point2D }> {
  const H = neckToImageHomography(calibration.corners)
  if (!H) return []
  const lines: Array<{ fret: number; a: Point2D; b: Point2D }> = []
  for (let fret = 0; fret <= Math.min(calibration.maxFrets, 24); fret++) {
    const u = fretToU(fret)
    lines.push({
      fret,
      a: applyHomography(H, { x: u, y: 0 }),
      b: applyHomography(H, { x: u, y: 1 }),
    })
  }
  return lines
}

const FINGERTIP_INDICES: readonly { finger: 1 | 2 | 3 | 4; idx: number }[] = [
  { finger: 1, idx: 8 }, // index tip
  { finger: 2, idx: 12 }, // middle tip
  { finger: 3, idx: 16 }, // ring tip
  { finger: 4, idx: 20 }, // pinky tip
]

/** String under a position across the neck (0 = lowest string's edge, 1 = highest's). */
function stringAt(v: number, stringCount: number): number {
  return Math.round(Math.max(0, Math.min(1, v)) * (stringCount - 1)) + 1
}

/** The same fingertips on an instrument with another number of strings. */
export function tipsForStringCount(
  tips: readonly ProjectedFingertip[],
  stringCount: number,
): ProjectedFingertip[] {
  return tips.map((t) => ({ ...t, string: stringAt(t.v, stringCount) }))
}

/**
 * Projects the fretting hand's 4 fingertips onto `(string, fret)` using the active
 * neck homography (PRD §6.5 T2). Thumb is behind the neck and omitted unless visible.
 */
export function projectFrettingHand(
  landmarks: readonly Point3D[] | null,
  score: number,
  calibration: NeckCalibration | null,
): ProjectedFingertip[] {
  if (!landmarks || !calibration || landmarks.length < 21) return []
  const H = imageToNeckHomography(calibration.corners)
  if (!H) return []

  const maxU = fretToU(calibration.maxFrets)
  const stringCount = Math.max(4, calibration.stringCount)
  const out: ProjectedFingertip[] = []

  for (const { finger, idx } of FINGERTIP_INDICES) {
    const pt: Point3D | undefined = landmarks[idx]
    if (!pt) continue
    const uv = applyHomography(H, { x: pt.x, y: pt.y })
    const inBounds = uv.x >= -0.05 && uv.x <= maxU + 0.08 && uv.y >= -0.25 && uv.y <= 1.25
    const continuousFret = uToFret(Math.max(0, uv.x))
    const fret = Math.max(0, Math.min(calibration.maxFrets, Math.ceil(continuousFret)))
    const string = stringAt(uv.y, stringCount)
    // Confidence drops near neck edges so ambiguous fingertips fade cleanly.
    const edgePenalty = uv.y < 0 || uv.y > 1 || uv.x < 0 || uv.x > maxU ? 0.55 : 1.0
    out.push({
      finger,
      string,
      fret,
      confidence: Math.max(0, Math.min(1, score * edgePenalty)),
      inBounds,
      u: uv.x,
      v: uv.y,
    })
  }
  return out
}

/**
 * Monitors whether the fretting hand stays near the calibrated neck; flags `lost`
 * after sustained out-of-bounds frames so THEORY can prompt recalibration (PRD §6.5 T6).
 */
export class NeckDriftMonitor {
  private outOfBoundsStreak = 0

  reset(): void {
    this.outOfBoundsStreak = 0
  }

  update(tips: readonly ProjectedFingertip[]): boolean {
    if (tips.length === 0) return false
    const anyInBounds = tips.some((t) => t.inBounds)
    if (anyInBounds) {
      this.outOfBoundsStreak = 0
      return false
    }
    this.outOfBoundsStreak++
    return this.outOfBoundsStreak >= 45
  }
}
