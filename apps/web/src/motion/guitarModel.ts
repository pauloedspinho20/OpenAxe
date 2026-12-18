/**
 * NOT WIRED UP: there is no trained model yet, so nothing calls this file
 * (see scripts/guitar-model/README.md).
 *
 * Guitar keypoint detection runtime & automatic neck calibration (PRD §6.6 G1–G3, §8.1).
 *
 * Self-hosted ONNX model interface (WebGPU with WASM fallback). Never fetches
 * external models; when `guitar_keypoints.onnx` is absent, falls back cleanly
 * to manual 4-point neck calibration (T1).
 */
import { clamp01 } from './calibration'
import type { NeckCalibration, Point2D } from './neckTracker'

/** 11+ semantic guitar keypoints in normalized [0..1] image coordinates (PRD §6.6 G1). */
export interface GuitarKeypoints {
  nutLow: Point2D
  nutHigh: Point2D
  fret12Low: Point2D
  fret12High: Point2D
  fretboardEnd: Point2D
  bridge: Point2D
  headstockTip: Point2D
  bodyOutline: Point2D[]
  /** Overall detection confidence in [0..1]. */
  score: number
}

export interface GuitarKeypointDetector {
  init(modelUrl: string): Promise<{ available: boolean; provider: string }>
  detect(source: ImageBitmap): Promise<GuitarKeypoints | null>
  dispose(): void
}

const AUTO_CAL_MIN_SCORE = 0.75

/**
 * Decodes a flat `[K * 3]` tensor (`x, y, conf` per keypoint) into `GuitarKeypoints`.
 * Layout:
 *   0: nutLow, 1: nutHigh, 2: fret12Low, 3: fret12High,
 *   4: fretboardEnd, 5: bridge, 6: headstockTip, 7..N: bodyOutline points
 */
export function decodeGuitarKeypoints(
  data: Float32Array | readonly number[],
): GuitarKeypoints | null {
  if (data.length < 7 * 3) return null
  const pt = (idx: number): { p: Point2D; c: number } => ({
    p: { x: clamp01(data[idx * 3] ?? 0), y: clamp01(data[idx * 3 + 1] ?? 0) },
    c: clamp01(data[idx * 3 + 2] ?? 0),
  })

  const nutLow = pt(0)
  const nutHigh = pt(1)
  const fret12Low = pt(2)
  const fret12High = pt(3)
  const fretboardEnd = pt(4)
  const bridge = pt(5)
  const headstockTip = pt(6)

  const bodyOutline: Point2D[] = []
  const totalPts = Math.floor(data.length / 3)
  for (let i = 7; i < totalPts; i++) {
    const bp = pt(i)
    if (bp.c >= 0.3) bodyOutline.push(bp.p)
  }

  const coreScore = Math.min(nutLow.c, nutHigh.c, fret12Low.c, fret12High.c)
  return {
    nutLow: nutLow.p,
    nutHigh: nutHigh.p,
    fret12Low: fret12Low.p,
    fret12High: fret12High.p,
    fretboardEnd: fretboardEnd.p,
    bridge: bridge.p,
    headstockTip: headstockTip.p,
    bodyOutline,
    score: coreScore,
  }
}

/**
 * Converts confident guitar keypoints into an automatic `NeckCalibration` (PRD §6.6 G2).
 * Returns null if confidence is below threshold so manual calibration remains the fallback.
 */
export function keypointsToNeckCalibration(
  kp: GuitarKeypoints | null,
  stringCount = 6,
  maxFrets = 24,
  nowMs = Date.now(),
): NeckCalibration | null {
  if (!kp || kp.score < AUTO_CAL_MIN_SCORE) return null
  return {
    corners: {
      nutLow: kp.nutLow,
      nutHigh: kp.nutHigh,
      fret12Low: kp.fret12Low,
      fret12High: kp.fret12High,
    },
    stringCount,
    maxFrets,
    calibratedAt: nowMs,
    source: 'auto',
  }
}

/**
 * Extracts `neckAngle` and `guitarMotion` (0..1) directly from guitar keypoints
 * without needing manual calibration (PRD §6.6 G3).
 */
export function keypointsToGuitarMotion(
  kp: GuitarKeypoints,
  prev: GuitarKeypoints | null,
  dtSec: number,
): { neckAngle: number; guitarMotion: number } {
  const nutMidX = (kp.nutLow.x + kp.nutHigh.x) * 0.5
  const nutMidY = (kp.nutLow.y + kp.nutHigh.y) * 0.5
  const dx = Math.max(0.05, Math.abs(kp.bridge.x - nutMidX))
  const dy = kp.bridge.y - nutMidY // positive when headstock/nut is raised higher than bridge
  const angle = Math.atan2(dy, dx)
  const neckAngle = clamp01(0.5 + angle / 1.4)

  let guitarMotion = 0
  if (prev && dtSec > 1e-4) {
    const prevNutX = (prev.nutLow.x + prev.nutHigh.x) * 0.5
    const prevNutY = (prev.nutLow.y + prev.nutHigh.y) * 0.5
    const speed = Math.hypot(nutMidX - prevNutX, nutMidY - prevNutY) / dtSec
    guitarMotion = clamp01(speed / 1.5)
  }

  return { neckAngle, guitarMotion }
}
