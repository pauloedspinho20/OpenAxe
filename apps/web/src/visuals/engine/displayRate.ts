/**
 * Estimates the active monitor's refresh rate from `requestAnimationFrame`
 * timestamps. Uses the 25th-percentile frame interval over a short sliding
 * window so occasional slow frames do not drag the estimate down, and snaps
 * within 3% to common hardware refresh rates (catching 59.94/119.88 Hz NTSC
 * jitter as well as minor rAF timer variance).
 */

export const STANDARD_REFRESH_RATES = [
  24, 30, 48, 50, 60, 72, 75, 90, 100, 120, 144, 165, 180, 200, 240, 300, 360, 480,
] as const

const MAX_SAMPLES = 30
const MIN_SAMPLES = 12
const MIN_DT_MS = 1
const MAX_DT_MS = 100
const SNAP_TOLERANCE = 0.03

/** Snaps `rawHz` to the nearest standard refresh rate within 3%, else rounds. */
export function snapRefreshRate(rawHz: number): number {
  if (!Number.isFinite(rawHz) || rawHz <= 0) return 60
  let bestRate: number | null = null
  let bestError = Infinity
  for (const std of STANDARD_REFRESH_RATES) {
    const err = Math.abs(rawHz - std) / std
    if (err <= SNAP_TOLERANCE && err < bestError) {
      bestError = err
      bestRate = std
    }
  }
  return bestRate ?? Math.max(1, Math.round(rawHz))
}

export class DisplayRateTracker {
  private readonly deltas: number[] = []
  private prevNow = 0
  private rate: number | null = null

  get current(): number | null {
    return this.rate
  }

  /**
   * Clears the timestamp anchor (e.g. when the frame loop pauses or resumes)
   * without discarding the already-measured display rate.
   */
  resetTiming(): void {
    this.prevNow = 0
  }

  /**
   * Records a `requestAnimationFrame` timestamp in milliseconds and returns the
   * snapped refresh rate once enough samples are collected, or `null` before
   * {@link MIN_SAMPLES} valid deltas have been observed.
   */
  sample(now: number): number | null {
    if (this.prevNow > 0) {
      const dt = now - this.prevNow
      if (dt > MIN_DT_MS && dt < MAX_DT_MS) {
        if (this.deltas.length >= MAX_SAMPLES) this.deltas.shift()
        this.deltas.push(dt)
      }
    }
    this.prevNow = now

    if (this.deltas.length < MIN_SAMPLES) return null
    const sorted = [...this.deltas].sort((a, b) => a - b)
    const p25 = sorted[Math.floor(sorted.length * 0.25)]!
    this.rate = snapRefreshRate(1000 / p25)
    return this.rate
  }
}
