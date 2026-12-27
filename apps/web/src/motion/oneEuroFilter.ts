import type { Point3D } from './types'

/**
 * One Euro Filter (Casiez et al., 2012) — adaptive low-pass filter that stays
 * rock-steady at rest while reacting quickly to intentional movement (PRD §8.1).
 */
export class OneEuroFilter {
  private readonly minCutoff: number
  private readonly beta: number
  private readonly dCutoff: number
  private xPrev: number | null = null
  private dxPrev = 0
  private tPrev: number | null = null

  constructor(minCutoff = 1.2, beta = 0.4, dCutoff = 1.0) {
    this.minCutoff = minCutoff
    this.beta = beta
    this.dCutoff = dCutoff
  }

  reset(value?: number): void {
    this.xPrev = value ?? null
    this.dxPrev = 0
    this.tPrev = null
  }

  filter(value: number, timestampSec: number): number {
    if (!Number.isFinite(value)) return this.xPrev ?? 0
    if (this.xPrev === null || this.tPrev === null) {
      this.xPrev = value
      this.tPrev = timestampSec
      return value
    }

    const dt = Math.max(1 / 240, timestampSec - this.tPrev)
    const dx = (value - this.xPrev) / dt
    const alphaD = smoothingFactor(dt, this.dCutoff)
    const edx = exponentialSmoothing(alphaD, dx, this.dxPrev)

    const cutoff = this.minCutoff + this.beta * Math.abs(edx)
    const alpha = smoothingFactor(dt, cutoff)
    const filtered = exponentialSmoothing(alpha, value, this.xPrev)

    this.xPrev = filtered
    this.dxPrev = edx
    this.tPrev = timestampSec
    return filtered
  }
}

export class OneEuroFilter3D {
  private readonly fx: OneEuroFilter
  private readonly fy: OneEuroFilter
  private readonly fz: OneEuroFilter

  constructor(minCutoff = 1.5, beta = 0.5, dCutoff = 1.0) {
    this.fx = new OneEuroFilter(minCutoff, beta, dCutoff)
    this.fy = new OneEuroFilter(minCutoff, beta, dCutoff)
    this.fz = new OneEuroFilter(minCutoff, beta, dCutoff)
  }

  reset(): void {
    this.fx.reset()
    this.fy.reset()
    this.fz.reset()
  }

  filter(point: Point3D, timestampSec: number): Point3D {
    return {
      x: this.fx.filter(point.x, timestampSec),
      y: this.fy.filter(point.y, timestampSec),
      z: this.fz.filter(point.z, timestampSec),
      ...(point.visibility !== undefined ? { visibility: point.visibility } : {}),
    }
  }
}

function smoothingFactor(dt: number, cutoff: number): number {
  const r = 2 * Math.PI * cutoff * dt
  return r / (r + 1)
}

function exponentialSmoothing(alpha: number, current: number, previous: number): number {
  return alpha * current + (1 - alpha) * previous
}
