/**
 * Adapted from rauchg/vinyl (https://github.com/rauchg/vinyl)
 * Copyright (c) 2026 Guillermo Rauch, MIT License
 *
 * Physical constants of the disc, the lathe and the turntable (SI units throughout),
 * deterministic mulberry32 RNG, and lightweight record/groove map synthesis from
 * OpenAxe's waveform peaks.
 */

export const TAU = Math.PI * 2

export const RPM33 = 100 / 3
export const W33 = (TAU * RPM33) / 60 // nominal angular velocity (rad/s)
export const REV_SECONDS = 60 / RPM33 // 1.8 s per revolution

// 12" LP geometry (metres)
export const R_DISC = 0.1508 // disc radius
export const R_LEADIN = 0.149 // lead-in groove starts here
export const R_PROGRAM = 0.1463 // outermost programme radius
export const R_PROGRAM_MIN = 0.0603 // innermost programme radius
export const R_LOCK = 0.0532 // locked (run-out) groove
export const R_LABEL = 0.05

// Groove profile constants
export const GROOVE_W = 30e-6
export const LAND_MIN = 15e-6
export const TAB_PER_REV = 64 // radius-table knots per revolution

// Tonearm (9", Baerwald alignment, nulls at 66.0 / 120.9 mm)
export const ARM_LE = 0.2286 // effective length (pivot -> stylus)
export const ARM_D = Math.sqrt(ARM_LE * ARM_LE - 0.066 * 0.1209) // pivot -> spindle
export const ARM_BETA = Math.asin((0.066 + 0.1209) / (2 * ARM_LE)) // headshell offset angle
export const PIVOT_ANG = (27 * Math.PI) / 180
export const PIVOT_X = ARM_D * Math.cos(PIVOT_ANG)
export const PIVOT_Y = ARM_D * Math.sin(PIVOT_ANG)

/** Arm swing angle alpha (world, radians) that puts the stylus at radius r from the spindle. */
export function alphaForRadius(r: number): number {
  const c = (ARM_D * ARM_D + ARM_LE * ARM_LE - r * r) / (2 * ARM_D * ARM_LE)
  return PIVOT_ANG + Math.PI + Math.acos(Math.max(-1, Math.min(1, c)))
}

export function stylusXY(alpha: number): [number, number] {
  return [PIVOT_X + ARM_LE * Math.cos(alpha), PIVOT_Y + ARM_LE * Math.sin(alpha)]
}

export const ALPHA_REST = alphaForRadius(0.172)
export const ALPHA_MIN = alphaForRadius(0.049)

/** Radius of the groove centreline at unwrapped groove angle theta (Catmull-Rom on rTab). */
export function grooveRadius(rTab: Float64Array, theta: number): number {
  const x = theta * (TAB_PER_REV / TAU)
  const n = rTab.length
  if (n === 0) return R_PROGRAM
  if (x <= 0) return rTab[0] ?? R_PROGRAM
  if (x >= n - 1) return rTab[n - 1] ?? R_LOCK
  const i = Math.floor(x)
  const f = x - i
  const p1 = rTab[i] ?? R_PROGRAM
  const p2 = rTab[i + 1] ?? p1
  const p0 = i > 0 ? (rTab[i - 1] ?? p1) : 2 * p1 - p2
  const p3 = i + 2 < n ? (rTab[i + 2] ?? p2) : 2 * p2 - p1
  return (
    p1 + 0.5 * f * (p2 - p0 + f * (2 * p0 - 5 * p1 + 4 * p2 - p3 + f * (3 * (p1 - p2) + p3 - p0)))
  )
}

/** Inverse: unwrapped groove angle whose centreline radius is r (table is monotonically non-increasing). */
export function thetaForRadius(rTab: Float64Array, r: number): number {
  let lo = 0
  let hi = rTab.length - 1
  if (hi <= 0) return 0
  if (r >= (rTab[0] ?? R_LEADIN)) return 0
  if (r <= (rTab[hi] ?? R_LOCK)) return (hi * TAU) / TAB_PER_REV
  while (hi - lo > 1) {
    const m = (lo + hi) >> 1
    if ((rTab[m] ?? R_LOCK) > r) lo = m
    else hi = m
  }
  const rLo = rTab[lo] ?? R_LEADIN
  const rHi = rTab[hi] ?? R_LOCK
  const d = rLo - rHi
  return ((lo + (d > 0 ? (rLo - r) / d : 0)) * TAU) / TAB_PER_REV
}

/** Deterministic RNG (mulberry32). */
export function rng(seed: number): (() => number) & { gauss: () => number } {
  let a = seed >>> 0
  const u = (() => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = a
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }) as (() => number) & { gauss: () => number }
  u.gauss = () => {
    const r = Math.sqrt(-2 * Math.log(1 - Math.min(0.999999, u())))
    return r * Math.cos(TAU * u())
  }
  return u
}

export interface VinylWarp {
  k: number
  amp: number
  ph: number
}

export interface VinylScratch {
  r0: number
  r1: number
  phi0: number
  phi1: number
}

export interface VinylRecordMetadata {
  rTab: Float64Array
  thetaEnd: number
  warp: VinylWarp[]
  scratches: VinylScratch[]
  ecc: [number, number]
  condition: { dust: number }
  tracks: { title: string; artist?: string }[]
}

export interface VinylGrooveVis {
  data: Uint8Array
  cols: number
  rows: number
}

const clamp = (v: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, v))
const lerp = (a: number, b: number, t: number): number => a + (b - a) * t

/** Programme radius (metres) for normalized playback progress [0, 1]. */
export function radiusForProgress(progress: number): number {
  return lerp(R_PROGRAM, R_PROGRAM_MIN, clamp(progress, 0, 1))
}

/** Normalized playback progress [0, 1] for a picked radius on the disc. */
export function progressForRadius(r: number): number {
  return clamp((R_PROGRAM - r) / (R_PROGRAM - R_PROGRAM_MIN), 0, 1)
}

/**
 * Synthesize a monotonically decreasing spiral groove table (`rec`) and per-revolution
 * modulation brightness texture (`vis`) directly from OpenAxe's track peaks & duration.
 * Quiet sections render darker and loud transients shimmer brighter on the vinyl surface.
 */
export function buildSyntheticRecord(
  title: string,
  artist: string | undefined,
  peaks: Float32Array | number[] | undefined,
  duration: number,
): { rec: VinylRecordMetadata; vis: VinylGrooveVis } {
  const safeDuration = Number.isFinite(duration) && duration > 0 ? duration : 180
  const programRevs = clamp(Math.ceil(safeDuration / REV_SECONDS), 60, 480)
  const leadInRevs = 2
  const leadOutRevs = 2
  const totalRevs = leadInRevs + programRevs + leadOutRevs

  const totalKnots = totalRevs * TAB_PER_REV + 1
  const rTab = new Float64Array(totalKnots)
  for (let i = 0; i < totalKnots; i++) {
    const rev = i / TAB_PER_REV
    if (rev < leadInRevs) {
      rTab[i] = lerp(R_LEADIN, R_PROGRAM, rev / leadInRevs)
    } else if (rev < leadInRevs + programRevs) {
      rTab[i] = lerp(R_PROGRAM, R_PROGRAM_MIN, (rev - leadInRevs) / programRevs)
    } else {
      rTab[i] = lerp(R_PROGRAM_MIN, R_LOCK, (rev - leadInRevs - programRevs) / leadOutRevs)
    }
  }

  const cols = 256
  const rows = totalRevs
  const data = new Uint8Array(rows * cols)
  const peakCount = peaks?.length ?? 0

  for (let row = 0; row < rows; row++) {
    const rowOffset = row * cols
    if (row < leadInRevs || row >= leadInRevs + programRevs) {
      for (let col = 0; col < cols; col++) {
        data[rowOffset + col] = 14
      }
      continue
    }

    for (let col = 0; col < cols; col++) {
      const t = clamp((row - leadInRevs + col / cols) / programRevs, 0, 1)
      let amp = 0.25
      if (peakCount > 0 && peaks) {
        const idx = clamp(Math.floor(t * (peakCount - 1)), 0, peakCount - 1)
        const v0 = Math.abs(peaks[idx] ?? 0)
        const v1 = Math.abs(peaks[Math.min(peakCount - 1, idx + 1)] ?? v0)
        amp = clamp(Math.max(v0, v1) * 0.9 + 0.1, 0.08, 1)
      } else {
        // Gentle groove texture when metadata lacks peaks (e.g., short or unloaded sample)
        const wave = 0.5 + 0.5 * Math.sin(t * 28 + (col / cols) * TAU * 2)
        amp = 0.2 + wave * 0.35
      }
      data[rowOffset + col] = Math.round(amp * 235)
    }
  }

  // Seed slight deterministic shelf character from the track title so each record feels organic
  let seed = 17
  for (let i = 0; i < title.length; i++) seed = (seed * 31 + title.charCodeAt(i)) >>> 0
  const rand = rng(seed || 41)

  const scratches: VinylScratch[] = []
  for (let i = 0; i < 3; i++) {
    const r0 = lerp(R_PROGRAM_MIN + 0.01, R_PROGRAM - 0.015, rand())
    const r1 = Math.min(R_PROGRAM, r0 + 0.008 + rand() * 0.018)
    const phi0 = rand() * TAU
    scratches.push({ r0, r1, phi0, phi1: phi0 + (rand() - 0.5) * 0.14 })
  }

  return {
    rec: {
      rTab,
      thetaEnd: totalRevs * TAU,
      warp: [{ k: 1, amp: 0.00018, ph: rand() * TAU }],
      scratches,
      ecc: [0, 0],
      condition: { dust: 0.18 },
      tracks: [artist ? { title, artist } : { title }],
    },
    vis: { data, cols, rows },
  }
}
