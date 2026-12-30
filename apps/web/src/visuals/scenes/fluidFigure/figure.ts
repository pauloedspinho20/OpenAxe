/**
 * The figure and studio of the Fluid Figure scene as data (see ./definition.ts
 * for credit): the lofted cross sections, the fluid cells and the light panels.
 * The head is about 1 unit tall with the chin at y = -0.06.
 */
export type Triple = readonly [number, number, number]

export const HEAD_CELLS = 18
/** Per side. */
export const ARM_CELLS = 6
export const CELL_COUNT = HEAD_CELLS + ARM_CELLS * 2

export const VOLUME_MIN: Triple = [-1.42, -1.75, -0.62]
export const VOLUME_MAX: Triple = [1.42, 1.05, 0.62]
export const VOLUME_RES: Triple = [168, 168, 76]

/** The ears are too fine for the main volume: one side gets its own box, mirrored in the shader. */
export const EAR_MIN: Triple = [0.235, 0.215, -0.25]
export const EAR_MAX: Triple = [0.445, 0.595, 0.07]
export const EAR_RES: Triple = [54, 96, 82]

/** The moving fluid is written once per frame into a small distance atlas (slices along z). */
export const FLUID_MIN: Triple = [-1.16, -1.62, -0.46]
export const FLUID_MAX: Triple = [1.16, 0.96, 0.46]
export const FLUID_RES: Triple = [84, 94, 34]
export const FLUID_TILES = [7, 5] as const

export const PROFILE_SIZE = 512
export const PROFILE_MIN = -1.85
export const PROFILE_MAX = 1.15

/** y, half width, centre z, front ratio (width / depth), back ratio. */
const HEAD_SLICES: readonly (readonly number[])[] = [
  [-0.061, 0.0, 0.215, 0.8, 1.1],
  [-0.05, 0.066, 0.212, 0.8, 1.1],
  [-0.019, 0.122, 0.19, 0.82, 1.15],
  [0.037, 0.178, 0.13, 0.8, 1.17],
  [0.111, 0.222, 0.08, 0.79, 1.1],
  [0.204, 0.265, 0.03, 0.8, 0.98],
  [0.324, 0.303, -0.02, 0.8, 0.92],
  [0.444, 0.328, -0.055, 0.82, 0.89],
  [0.574, 0.341, -0.07, 0.84, 0.88],
  [0.694, 0.325, -0.06, 0.86, 0.86],
  [0.787, 0.287, -0.05, 0.9, 0.84],
  [0.852, 0.236, -0.04, 0.94, 0.84],
  [0.907, 0.14, -0.035, 0.95, 0.85],
  [0.931, 0.0, -0.03, 0.95, 0.85],
]

/** y, half width, centre z, half depth. */
const BODY_SLICES: readonly (readonly number[])[] = [
  [-1.8, 1.27, -0.06, 0.38],
  [-1.2, 1.255, -0.06, 0.38],
  [-1.0, 1.215, -0.06, 0.37],
  [-0.85, 1.165, -0.06, 0.35],
  [-0.72, 1.105, -0.07, 0.325],
  [-0.59, 1.025, -0.08, 0.295],
  [-0.48, 0.915, -0.085, 0.262],
  [-0.42, 0.8, -0.085, 0.243],
  [-0.385, 0.675, -0.085, 0.232],
  [-0.34, 0.56, -0.085, 0.22],
  [-0.28, 0.45, -0.08, 0.207],
  [-0.22, 0.36, -0.075, 0.197],
  [-0.17, 0.29, -0.07, 0.19],
  [-0.12, 0.236, -0.065, 0.186],
  [-0.06, 0.206, -0.06, 0.185],
  [0.02, 0.196, -0.055, 0.187],
  [0.2, 0.196, -0.05, 0.19],
  [0.34, 0.17, -0.05, 0.17],
  [0.42, 0.0, -0.05, 0.17],
]

/** Monotone cubic interpolation, linear beyond the ends. */
function sampleCurve(xs: readonly number[], ys: readonly number[], x: number): number {
  const n = xs.length
  const slope = (i: number) => (ys[i + 1]! - ys[i]!) / (xs[i + 1]! - xs[i]!)
  if (x <= xs[0]!) return ys[0]! + slope(0) * (x - xs[0]!)
  if (x >= xs[n - 1]!) return ys[n - 1]! + slope(n - 2) * (x - xs[n - 1]!)
  let i = 0
  while (x > xs[i + 1]!) i++
  const tangent = (k: number) => {
    if (k === 0) return slope(0)
    if (k === n - 1) return slope(n - 2)
    const a = slope(k - 1)
    const b = slope(k)
    if (a * b <= 0) return 0
    const h0 = xs[k]! - xs[k - 1]!
    const h1 = xs[k + 1]! - xs[k]!
    const w0 = 2 * h1 + h0
    const w1 = h1 + 2 * h0
    return (w0 + w1) / (w0 / a + w1 / b)
  }
  const h = xs[i + 1]! - xs[i]!
  const t = (x - xs[i]!) / h
  const t2 = t * t
  const t3 = t2 * t
  return (
    (2 * t3 - 3 * t2 + 1) * ys[i]! +
    (t3 - 2 * t2 + t) * h * tangent(i) +
    (-2 * t3 + 3 * t2) * ys[i + 1]! +
    (t3 - t2) * h * tangent(i + 1)
  )
}

/**
 * Head (row 0) and body (row 1) slices resampled over y as RGBA: squared half
 * width, centre z, then the two ratios (the body has only a half depth).
 */
export function bakeProfiles(): Float32Array<ArrayBuffer> {
  const data = new Float32Array(PROFILE_SIZE * 2 * 4)
  const rows = [
    { slices: HEAD_SLICES, radius: 5 },
    { slices: BODY_SLICES, radius: 6 },
  ]
  rows.forEach(({ slices, radius }, row) => {
    const ys = slices.map((s) => s[0]!)
    const columns = [1, 2, 3, 4].map((c) => slices.map((s) => (c === 1 ? s[1]! ** 2 : (s[c] ?? 0))))
    const raw = new Float32Array(PROFILE_SIZE * 4)
    for (let i = 0; i < PROFILE_SIZE; i++) {
      const y = PROFILE_MIN + ((PROFILE_MAX - PROFILE_MIN) * i) / (PROFILE_SIZE - 1)
      const inside = Math.min(Math.max(y, ys[0]!), ys[ys.length - 1]!)
      // Only the width runs on past the ends, so the loft closes there.
      columns.forEach((column, c) => {
        raw[i * 4 + c] = sampleCurve(ys, column, c === 0 ? y : inside)
      })
    }
    // Light smoothing removes the curvature steps of the hand-made slices.
    for (let i = 0; i < PROFILE_SIZE; i++) {
      for (let c = 0; c < 4; c++) {
        let sum = 0
        let weight = 0
        for (let k = -radius * 2; k <= radius * 2; k++) {
          const j = Math.min(Math.max(i + k, 0), PROFILE_SIZE - 1)
          const w = Math.exp(-0.5 * (k / radius) ** 2)
          sum += raw[j * 4 + c]! * w
          weight += w
        }
        data[(row * PROFILE_SIZE + i) * 4 + c] = sum / weight
      }
    }
  })
  return data
}

export interface Panel {
  /** Degrees; 0, 0 is straight behind the figure. */
  readonly az: number
  readonly el: number
  /** Half size. */
  readonly w: number
  readonly h: number
  readonly soft: number
  readonly gain: number
  /** -1 = base light, -2 = white window for small highlights, 0..4 = offset in the colour sequence. */
  readonly slot: number
}

export const PANELS: readonly Panel[] = [
  { az: -6, el: 62, w: 1.05, h: 0.62, soft: 0.45, gain: 1.15, slot: -1 },
  { az: -62, el: 6, w: 0.62, h: 0.85, soft: 0.4, gain: 1.05, slot: -1 },
  { az: 68, el: -4, w: 0.62, h: 0.9, soft: 0.35, gain: 1.0, slot: -1 },
  { az: 27, el: -27, w: 0.34, h: 0.22, soft: 0.02, gain: 1.15, slot: 0 },
  { az: -33, el: 27, w: 0.22, h: 0.32, soft: 0.02, gain: 1.1, slot: 1 },
  { az: 42, el: 27, w: 0.13, h: 0.42, soft: 0.06, gain: 1.55, slot: 4 },
  { az: -30, el: -42, w: 0.5, h: 0.26, soft: 0.04, gain: 1.05, slot: 2 },
  { az: 118, el: 32, w: 0.6, h: 0.45, soft: 0.05, gain: 1.25, slot: 3 },
  { az: -142, el: 38, w: 0.15, h: 0.12, soft: 0.02, gain: 26.0, slot: -2 },
  { az: 160, el: 24, w: 0.05, h: 0.1, soft: 0.01, gain: 26.0, slot: -2 },
]

/** x, y, z, radius, how strongly the cell moves. */
type CellRow = readonly [number, number, number, number, number]

const HEAD_CELL_LAYOUT: readonly CellRow[] = [
  // Core
  [0.0, 0.5, -0.1, 0.29, 0.3],
  [0.0, 0.2, 0.06, 0.2, 0.5],
  // Forehead and temples
  [0.02, 0.68, 0.15, 0.2, 1.0],
  [-0.215, 0.67, 0.05, 0.18, 1.0],
  [0.225, 0.65, 0.04, 0.175, 1.0],
  // Crown
  [-0.105, 0.78, -0.02, 0.135, 1.1],
  [0.11, 0.79, 0.0, 0.13, 1.1],
  // Eyes, cheeks, nose
  [-0.15, 0.42, 0.18, 0.16, 1.2],
  [0.16, 0.435, 0.17, 0.16, 1.2],
  [0.0, 0.32, 0.22, 0.15, 1.1],
  // Mouth and chin
  [-0.07, 0.155, 0.19, 0.14, 1.1],
  [0.075, 0.12, 0.18, 0.135, 1.1],
  // Back of the head
  [-0.15, 0.52, -0.27, 0.2, 0.9],
  [0.16, 0.56, -0.26, 0.195, 0.9],
  // Neck
  [0.0, 0.0, -0.01, 0.215, 0.5],
  [-0.092, -0.15, -0.015, 0.094, 0.5],
  [0.004, -0.122, -0.01, 0.166, 0.5],
  [0.096, -0.146, -0.025, 0.092, 0.5],
]

/** The two sides differ: a wide lobe on the left, a narrow one on the right. */
const ARM_CELL_LAYOUTS: readonly (readonly CellRow[])[] = [
  [
    [-0.93, -0.8, 0.0, 0.145, 1.0],
    [-0.75, -0.78, 0.04, 0.13, 1.0],
    [-0.62, -0.95, 0.06, 0.17, 1.0],
    [-0.84, -1.02, 0.02, 0.21, 0.7],
    [-0.5, -1.14, 0.08, 0.18, 0.9],
    [-0.7, -1.34, 0.02, 0.27, 0.5],
  ],
  [
    [0.86, -0.74, 0.0, 0.095, 1.0],
    [0.97, -0.86, -0.02, 0.12, 1.0],
    [0.86, -1.0, 0.02, 0.14, 0.9],
    [0.92, -1.18, 0.0, 0.19, 0.7],
    [0.4, -1.16, 0.1, 0.13, 1.0],
    [0.8, -1.42, 0.0, 0.25, 0.5],
  ],
]

export function seededRandom(seed: number): () => number {
  let s = seed >>> 0
  return () => {
    s = (s + 0x6d2b79f5) >>> 0
    let t = Math.imul(s ^ (s >>> 15), 1 | s)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

export interface Cell {
  readonly x: number
  readonly y: number
  readonly z: number
  readonly r: number
  readonly move: number
  readonly head: boolean
  /** For x, y, z and the radius. */
  readonly phase: Quad
  readonly rate: Quad
}
type Quad = readonly [number, number, number, number]

/** Head cells first, then the left and right shoulder: the order the shader reads them in. */
export function createCells(): Cell[] {
  const random = seededRandom(122)
  const angle = () => random() * Math.PI * 2
  const cell = ([x, y, z, r, move]: CellRow, head: boolean): Cell => ({
    x,
    y,
    z,
    r,
    move,
    head,
    phase: [angle(), angle(), angle(), angle()],
    rate: [0.7 + random() * 0.8, 0.6 + random() * 0.7, 0.6 + random() * 0.8, 0.5 + random() * 0.7],
  })
  return [
    ...HEAD_CELL_LAYOUT.map((row) => cell(row, true)),
    ...ARM_CELL_LAYOUTS.flat().map((row) => cell(row, false)),
  ]
}
