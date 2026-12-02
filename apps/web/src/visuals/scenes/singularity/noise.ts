import * as THREE from 'three/webgpu'

/**
 * Target per-channel statistics matching MisterPrada/singularity's `noise_deep.png`
 * so the shader's ramp/alpha thresholds (`0.78`, `0.75`, `19.75`) produce the
 * same wispy accretion disk density without bundling a binary texture asset.
 */
export const DEEP_NOISE_MEAN = 0.731
export const DEEP_NOISE_STD = 0.0456

const PERIODS = [4, 8, 16, 32, 64, 128] as const
const WEIGHTS = [1.0, 0.95, 0.48, 0.24, 0.12, 0.06] as const

function hash2d(ix: number, iy: number, seed: number): number {
  let h =
    (Math.imul(ix + 1, 374761393) ^ Math.imul(iy + 1, 668265263) ^ Math.imul(seed, 2654435761)) | 0
  h = Math.imul(h ^ (h >>> 13), 1274126177)
  h = Math.imul(h ^ (h >>> 16), 2246822519)
  h = h ^ (h >>> 15)
  return (h >>> 0) / 4294967296
}

interface AxisLookup {
  i0: Uint16Array
  i1: Uint16Array
  fade: Float32Array
}

function buildAxisLookup(size: number, period: number): AxisLookup {
  const i0 = new Uint16Array(size)
  const i1 = new Uint16Array(size)
  const fade = new Float32Array(size)
  for (let p = 0; p < size; p++) {
    const coord = (p / size) * period
    const idx0 = Math.floor(coord) % period
    const t = coord - Math.floor(coord)
    i0[p] = idx0
    i1[p] = (idx0 + 1) % period
    fade[p] = t * t * t * (t * (t * 6 - 15) + 10)
  }
  return { i0, i1, fade }
}

function generateChannel(
  size: number,
  seed: number,
  lookups: readonly AxisLookup[],
  out: Float32Array,
): void {
  out.fill(0)
  for (let oct = 0; oct < PERIODS.length; oct++) {
    const period = PERIODS[oct]!
    const weight = WEIGHTS[oct]!
    const { i0, i1, fade } = lookups[oct]!
    const octSeed = seed + oct * 977

    // Precompute the small periodic lattice for this octave.
    const grid = new Float32Array(period * period)
    for (let gy = 0; gy < period; gy++) {
      for (let gx = 0; gx < period; gx++) {
        grid[gy * period + gx] = hash2d(gx, gy, octSeed)
      }
    }

    for (let y = 0; y < size; y++) {
      const y0 = i0[y]! * period
      const y1 = i1[y]! * period
      const fy = fade[y]!
      const rowOffset = y * size
      for (let x = 0; x < size; x++) {
        const x0 = i0[x]!
        const x1 = i1[x]!
        const fx = fade[x]!
        const v00 = grid[y0 + x0]!
        const v10 = grid[y0 + x1]!
        const v01 = grid[y1 + x0]!
        const v11 = grid[y1 + x1]!
        const a = v00 + (v10 - v00) * fx
        const b = v01 + (v11 - v01) * fx
        out[rowOffset + x]! += (a + (b - a) * fy) * weight
      }
    }
  }

  let sum = 0
  for (let i = 0; i < out.length; i++) sum += out[i]!
  const mean = sum / out.length

  let sqSum = 0
  for (let i = 0; i < out.length; i++) {
    const d = out[i]! - mean
    sqSum += d * d
  }
  const std = Math.sqrt(sqSum / out.length) || 1
  const scale = DEEP_NOISE_STD / std

  for (let i = 0; i < out.length; i++) {
    const v = DEEP_NOISE_MEAN + (out[i]! - mean) * scale
    out[i] = Math.min(0.9, Math.max(0.55, v))
  }
}

/**
 * Generates a seamless, 3-channel periodic FBM RGBA buffer whose R/G/B channels
 * are uncorrelated and normalized to `(DEEP_NOISE_MEAN, DEEP_NOISE_STD)`.
 */
export function createDeepNoiseData(size = 512): Uint8Array {
  const lookups = PERIODS.map((period) => buildAxisLookup(size, period))
  const count = size * size
  const chR = new Float32Array(count)
  const chG = new Float32Array(count)
  const chB = new Float32Array(count)

  generateChannel(size, 3, lookups, chR)
  generateChannel(size, 8, lookups, chG)
  generateChannel(size, 10, lookups, chB)

  const rgba = new Uint8Array(count * 4)
  for (let i = 0; i < count; i++) {
    const o = i * 4
    rgba[o] = Math.round(chR[i]! * 255)
    rgba[o + 1] = Math.round(chG[i]! * 255)
    rgba[o + 2] = Math.round(chB[i]! * 255)
    rgba[o + 3] = 255
  }
  return rgba
}

/** Seamless RGBA DataTexture replacing `noise_deep.png`. */
export function createDeepNoiseTexture(size = 512): THREE.DataTexture {
  const data = createDeepNoiseData(size)
  const tex = new THREE.DataTexture(data, size, size, THREE.RGBAFormat)
  tex.wrapS = THREE.RepeatWrapping
  tex.wrapT = THREE.RepeatWrapping
  tex.minFilter = THREE.LinearFilter
  tex.magFilter = THREE.LinearFilter
  tex.generateMipmaps = false
  tex.colorSpace = THREE.NoColorSpace
  tex.needsUpdate = true
  return tex
}
