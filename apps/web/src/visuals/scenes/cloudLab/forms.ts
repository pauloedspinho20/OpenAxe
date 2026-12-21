/**
 * Seeded ellipsoidal cloud scaffold builder and procedural seamless 3D
 * lattice + Worley cellular noise volume, ported from Lovis Odin's Cloud Lab
 * (`forms.mjs` and `noise.mjs`, MIT).
 */
import * as THREE from 'three/webgpu'

import { CLOUDS, type CloudId, type CloudSpec } from './library'

export const FORM_GRID: readonly [number, number, number] = [96, 64, 96]

function mulberry32(seed: number): () => number {
  let n = seed >>> 0
  return () => {
    n = (n + 0x6d2b79f5) >>> 0
    let v = Math.imul(n ^ (n >>> 15), 1 | n)
    v ^= v + Math.imul(v ^ (v >>> 7), 61 | v)
    return ((v ^ (v >>> 14)) >>> 0) / 4294967296
  }
}

type PuffFn = (
  x: number,
  y: number,
  z: number,
  rx: number,
  ry: number,
  rz: number,
  k?: number,
) => void

interface RecipeContext {
  puff: PuffFn
  rand: () => number
  jitter: (amount: number) => number
}

function scaffold({ span, center }: CloudSpec) {
  const [nx, ny, nz] = FORM_GRID
  const data = new Uint8Array(nx * ny * nz)
  const sx = nx / span[0]
  const sy = ny / span[1]
  const sz = nz / span[2]

  const puff: PuffFn = (x, y, z, rx, ry, rz, k = 0.095) => {
    const r = Math.min(rx, ry, rz)
    const gain = 127.5 / 0.84
    const rel = 1 + Math.min(0.86, 0.49 / r)
    const cx = x * sx + nx * 0.5 - 0.5
    const cy = (y - center) * sy + ny * 0.5 - 0.5
    const cz = z * sz + nz * 0.5 - 0.5
    const ax = rx * sx
    const ay = ry * sy
    const az = rz * sz
    const x0 = Math.max(0, Math.floor(cx - ax * rel))
    const x1 = Math.min(nx, Math.ceil(cx + ax * rel) + 1)
    const y0 = Math.max(0, Math.floor(cy - ay * rel))
    const y1 = Math.min(ny, Math.ceil(cy + ay * rel) + 1)
    const z0 = Math.max(0, Math.floor(cz - az * rel))
    const z1 = Math.min(nz, Math.ceil(cz + az * rel) + 1)
    const width = k * gain
    const relSq = rel * rel
    for (let l = z0; l < z1; l++) {
      const dz = ((l - cz) / az) ** 2
      for (let j = y0; j < y1; j++) {
        const d = dz + ((j - cy) / ay) ** 2
        if (d > relSq) continue
        let idx = (l * ny + j) * nx + x0
        for (let m = x0; m < x1; m++, idx++) {
          const dist = d + ((m - cx) / ax) ** 2
          if (dist > relSq) continue
          const v = 127.5 + gain * r * (1 - Math.sqrt(dist))
          const b = data[idx]!
          const t = Math.max(0, width - Math.abs(b - v))
          data[idx] = Math.min(255, Math.max(v, b) + (0.25 * t * t) / width + 0.5)
        }
      }
    }
  }

  return { data, puff }
}

function cumulus({ puff, rand, jitter }: RecipeContext) {
  const tilt = jitter(0.17)
  const crown = jitter(0.42)
  const head = (x: number, y: number, z: number, r: number, h: number, d: number, n: number) => {
    puff(x, y, z, r, h, d)
    for (let i = 0; i < n; i++) {
      const a = rand() * Math.PI * 2
      const v = rand() * 1.44 - 0.52
      const u = Math.sqrt(1 - v * v)
      const size = 0.19 + rand() * 0.34
      const spread = 1 - size * 0.67 + rand() * 0.23
      const b = r * size
      puff(
        x + r * spread * u * Math.cos(a),
        y + h * v * spread,
        z + d * u * Math.sin(a) * spread,
        b,
        b * (0.78 + rand() * 0.51),
        b * (0.84 + rand() * 0.3),
        0.063,
      )
    }
  }
  puff(0, 0.48, 0.05, 2.9, 0.63, 1.63)
  for (let i = 0; i < 23; i++) {
    const x = jitter(3.12)
    const r = 0.38 + rand() * 0.65
    const z = jitter(1.35) * Math.sqrt(Math.max(0, 1 - (x / 3.5) ** 2))
    puff(x, 0.32 + rand() * 0.28, z, r * 1.33, 0.36 + r * 0.25, r * 0.96)
  }
  const heads: readonly [number, number, number, number, number, number, number][] = [
    [-2.47, 0.84, 0.07, 0.83, 0.68, 0.83, 13],
    [-1.84, 1.27, 0.35, 0.85, 0.84, 0.89, 12],
    [-1.25, 1.18, -0.61, 0.77, 0.9, 0.83, 13],
    [-0.72, 1.87, 0.11, 1.16, 1.46, 1.15, 19],
    [-0.58, 3, 0.22, 1.02, 1.12, 0.97, 18],
    [0.47, 1.85, 0.43, 1.27, 1.54, 1.34, 18],
    [0.75, 2.78, 0.53, 0.86, 0.91, 0.98, 15],
    [0.17, 1.21, -1.03, 1.03, 1.14, 0.89, 17],
    [1.51, 1.5, -0.44, 1.06, 1.11, 0.96, 17],
    [2.3, 1, 0.3, 0.88, 0.89, 0.72, 14],
    [3.1, 0.6, 0.25, 0.62, 0.48, 0.57, 8],
  ]
  for (const [x, y, z, r, h, d, n] of heads) {
    const s = 1 + jitter(0.135)
    head(
      x + jitter(0.23) + tilt * y,
      y + jitter(0.15) + crown * Math.max(0, y - 1) * 0.5,
      z + jitter(0.26),
      r * s,
      h * s,
      d * s,
      n,
    )
  }
  for (let i = 0; i < 26; i++) {
    const a = rand() * Math.PI * 2
    const b = 0.16 + 0.43 * rand()
    puff(
      3.57 * Math.cos(a) + jitter(0.46),
      rand() * 0.76,
      1.92 * Math.sin(a) + jitter(0.32),
      b,
      0.47 * b,
      b * 0.7,
    )
  }
}

function cumulonimbus({ puff, rand, jitter }: RecipeContext) {
  const shear = 0.86 + jitter(0.58)
  puff(-0.72, 0.91, 0, 5.08, 1.19, 3.02)
  for (let i = 0; i < 34; i++) {
    const x = jitter(4.6)
    const z = jitter(1.96)
    const h = 0.75 + rand() ** 2 * 3.57
    puff(x, 0.61 * h, z, 0.72 + rand(), 0.63 * h, 0.67 + rand())
  }
  for (let i = 0; i < 17; i++) {
    const a = i * 2.399
    const w = rand() * 2.37
    const x = -1.9 + w * Math.cos(a)
    const z = w * Math.sin(a)
    const h = 8.69 - w * 0.84 + jitter(1.26)
    const r = 1.03 + jitter(0.34)
    puff(x + shear * 0.5, h * 0.51, z, r, h * 0.51, r)
    for (let j = 0; j < 14; j++) {
      const y = 1.06 + rand() * (h - 0.72)
      const b = 0.46 + rand() * 0.69
      puff(x + shear * y * 0.137 + jitter(r), y, z + jitter(r), b, b * 1.21, b, 0.17)
    }
  }
  puff(0.67, 8.3, 0.49, 7.12, 1.07, 3.6, 0.2)
  for (let i = 0; i < 26; i++) {
    const x = jitter(5.86) + 0.78
    const r = rand() * 0.91 + 0.53
    puff(x, 8.26 + jitter(0.42), jitter(2.18), r * 2, r * 0.58, r, 0.14)
  }
  puff(-1.33, 9.03, -0.35, 2.3, 1.23, 1.74)
}

function cirrus({ puff, jitter, rand }: RecipeContext) {
  for (let i = 0; i < 17; i++) {
    const x = jitter(4.1)
    const y = 3 + jitter(1.51)
    const z = jitter(4.2)
    const l = 2.24 + rand() * 3.7
    puff(x, y, z, l, 0.27 + rand() * 0.24, 0.57 + rand() * 1.51)
    puff(x - l * 0.64, y - 0.04, z, l * 0.62, 0.24, 0.6)
  }
}

function lenticular({ puff, rand, jitter }: RecipeContext) {
  const layers = 4 + Math.floor(2 * rand())
  const shift = jitter(0.62)
  for (let i = 0; i < layers; i++) {
    const t = i / (layers - 1)
    const r = 4.2 - t * 1.17 + 0.79 * Math.sin(t * 4.64) + jitter(0.31)
    const y = 1.02 + 2.41 * t
    const x = shift * (i - 1) + jitter(0.28)
    puff(x, y, jitter(0.24), r, 0.25 + (1 - t) * 0.16, r * 0.67)
    puff(x + 0.12, y - 0.12, jitter(0.15), r * 0.84, 0.21, r * 0.56)
  }
}

function mammatus({ puff, jitter, rand }: RecipeContext) {
  puff(0, 4.23, 1.44, 8.82, 1.1, 7.42)
  for (let j = -3; j <= 6; j++) {
    for (let i = -5; i <= 5; i++) {
      const x = 1.57 * (i + 0.5 * (j & 1)) + jitter(0.34)
      const z = j * 1.42 + jitter(0.39)
      if (Math.hypot(x * 0.93, z - 1.7) > 7.95 + jitter(0.8)) continue
      const r = 0.7 + rand() * 0.4
      const h = 1.17 + rand() * 1.09 + 0.18 * Math.sin(i * 0.9 + j * 0.64)
      puff(x, 3.29 + jitter(0.23), z, r, h, r * 0.96, 0.14)
      if (rand() < 0.32) puff(x + 0.57, 3.18, z - 0.51, r * 0.58, h * 0.78, r * 0.52, 0.15)
    }
  }
}

function stratocumulus({ puff, rand, jitter }: RecipeContext) {
  for (let i = -5; i <= 5; i++) {
    for (let j = -6; j <= 6; j++) {
      if (rand() < 0.21) continue
      const x = i * 2.12 + jitter(0.73)
      const z = j * 1.86 + 0.48 * Math.sin(x * 0.92 + j * 0.8) + jitter(0.23)
      const r = 0.66 + rand() * 0.84
      puff(x, 0.83 + jitter(0.13), z, 1.36 * r, 0.54 * r, 0.75 * r, 0.14)
      puff(x - 0.63, 0.94 + jitter(0.24), z + 0.16, r, 0.47 * r, 0.57 * r)
    }
  }
}

function supercell({ puff, rand, jitter }: RecipeContext) {
  puff(-0.53, 3.7, 0, 3.9, 3, 3.7)
  puff(0.24, 6.3, 0.34, 8.64, 1.45, 6.23)
  puff(-1.21, 1.23, -0.6, 2.07, 1.14, 1.86)
  for (let i = 0; i < 90; i++) {
    const a = i * 0.37
    const h = 0.5 + rand() * 5.32
    const w = 1.19 + h * 0.9 + jitter(0.43)
    const b = 0.51 + rand() * 1.04
    puff(
      -1 + h * 0.22 + Math.cos(a) * w,
      h,
      Math.sin(a) * w * 0.83,
      b * 1.36,
      b * 0.53,
      b * 1.23,
      0.12,
    )
  }
  for (let i = 0; i < 22; i++) {
    const a = i * 0.22
    puff(
      -0.48 + 2.97 * Math.cos(a),
      1.15 + jitter(0.43),
      2.67 * Math.sin(a),
      0.77,
      0.46 + rand() * 0.51,
      0.81,
    )
  }
}

function sea({ puff, rand, jitter }: RecipeContext) {
  for (let i = 0; i < 138; i++) {
    const x = jitter(12)
    const z = jitter(12)
    const r = 0.34 + rand() * 1.42
    const h = 0.52 + rand() ** 3 * 1.74
    puff(x, 1.05, z, r, h, r, 0.21)
    puff(x + 0.59, 1.08 + h * 0.35, z + 0.34, r * 0.61, h * 0.59, r * 0.6)
  }
}

const RECIPES: Readonly<Record<CloudId, (ctx: RecipeContext) => void>> = {
  cumulus,
  cumulonimbus,
  cirrus,
  lenticular,
  mammatus,
  stratocumulus,
  supercell,
  sea,
}

export function buildFormTexture(
  id: CloudId,
  seed: number,
): {
  texture: THREE.Data3DTexture
  offset: [number, number, number]
} {
  const rand = mulberry32(seed)
  const jitter = (amount: number) => (2 * rand() - 1) * amount
  const spec = CLOUDS[id]
  const { data, puff } = scaffold(spec)
  const offset: [number, number, number] = [rand(), rand(), rand()]
  RECIPES[id]({ puff, rand, jitter })

  // Pack into RGBA8 so linear filtering works uniformly across WebGPU and WebGL2.
  const [nx, ny, nz] = FORM_GRID
  const rgba = new Uint8Array(nx * ny * nz * 4)
  for (let i = 0, j = 0; i < data.length; i++, j += 4) {
    const v = data[i]!
    rgba[j] = v
    rgba[j + 1] = v
    rgba[j + 2] = v
    rgba[j + 3] = 255
  }

  const texture = new THREE.Data3DTexture(rgba, nx, ny, nz)
  texture.format = THREE.RGBAFormat
  texture.type = THREE.UnsignedByteType
  texture.minFilter = THREE.LinearFilter
  texture.magFilter = THREE.LinearFilter
  const blanket = spec.kind === 5 || spec.kind === 7
  texture.wrapS = blanket ? THREE.MirroredRepeatWrapping : THREE.ClampToEdgeWrapping
  texture.wrapT = THREE.ClampToEdgeWrapping
  texture.wrapR = blanket ? THREE.MirroredRepeatWrapping : THREE.ClampToEdgeWrapping
  texture.needsUpdate = true

  return { texture, offset }
}

// Module-level cached procedural 64^3 tileable 3D noise volume (R = 4-octave smooth
// lattice fBM, GBA = 3-octave inverted Worley cellular noise).
let cachedCellsData: Uint8Array | null = null
const CELLS_N = 64

function generateCellsData(): Uint8Array {
  if (cachedCellsData) return cachedCellsData

  let seed = 773134
  const random = () => {
    seed = (Math.imul(1664525, seed) + 1013904223) >>> 0
    return seed / 4294967296
  }
  const smooth = (t: number) => t * t * (3 - 2 * t)
  const lerp = (a: number, b: number, t: number) => a + t * (b - a)

  const makeSmooth = (n: number) => {
    const a = new Float32Array(n * n * n)
    for (let i = 0; i < a.length; i++) a[i] = random()
    const idx = (x: number, y: number, z: number) =>
      (((x % n) + n) % n) + n * ((((y % n) + n) % n) + n * (((z % n) + n) % n))
    return (x: number, y: number, z: number) => {
      const fx = x * n
      const fy = y * n
      const fz = z * n
      const i = Math.floor(fx)
      const j = Math.floor(fy)
      const k = Math.floor(fz)
      const u = smooth(fx - i)
      const v = smooth(fy - j)
      const w = smooth(fz - k)
      const c000 = a[idx(i, j, k)]!
      const c100 = a[idx(i + 1, j, k)]!
      const c010 = a[idx(i, j + 1, k)]!
      const c110 = a[idx(i + 1, j + 1, k)]!
      const c001 = a[idx(i, j, k + 1)]!
      const c101 = a[idx(i + 1, j, k + 1)]!
      const c011 = a[idx(i, j + 1, k + 1)]!
      const c111 = a[idx(i + 1, j + 1, k + 1)]!
      return lerp(
        lerp(lerp(c000, c100, u), lerp(c010, c110, u), v),
        lerp(lerp(c001, c101, u), lerp(c011, c111, u), v),
        w,
      )
    }
  }

  const makeWorley = (n: number) => {
    const a = new Float32Array(n * n * n * 3)
    for (let i = 0; i < a.length; i++) a[i] = random()
    return (x: number, y: number, z: number) => {
      const fx = x * n
      const fy = y * n
      const fz = z * n
      const i = Math.floor(fx)
      const j = Math.floor(fy)
      const k = Math.floor(fz)
      let r = 1
      for (let dz = -1; dz <= 1; dz++) {
        const cz = k + dz
        const wz = ((cz % n) + n) % n
        const zOff = wz * n
        for (let dy = -1; dy <= 1; dy++) {
          const cy = j + dy
          const wy = ((cy % n) + n) % n
          const yOff = (wy + zOff) * n
          for (let dx = -1; dx <= 1; dx++) {
            const cx = i + dx
            const wx = ((cx % n) + n) % n
            const q = (wx + yOff) * 3
            const px = cx - fx + a[q]!
            const py = cy - fy + a[q + 1]!
            const pz = cz - fz + a[q + 2]!
            const d2 = px * px + py * py + pz * pz
            if (d2 < r) r = d2
          }
        }
      }
      return 1 - Math.sqrt(r)
    }
  }

  const f0 = makeSmooth(4)
  const f1 = makeSmooth(8)
  const f2 = makeSmooth(16)
  const f3 = makeSmooth(32)
  const w0 = makeWorley(5)
  const w1 = makeWorley(10)
  const w2 = makeWorley(18)

  const data = new Uint8Array(CELLS_N * CELLS_N * CELLS_N * 4)
  let ptr = 0
  for (let z = 0; z < CELLS_N; z++) {
    const s = (z + 0.5) / CELLS_N
    for (let y = 0; y < CELLS_N; y++) {
      const r = (y + 0.5) / CELLS_N
      for (let x = 0; x < CELLS_N; x++) {
        const q = (x + 0.5) / CELLS_N
        const fbm =
          0.58 * f0(q, r, s) + 0.25 * f1(q, r, s) + 0.12 * f2(q, r, s) + 0.05 * f3(q, r, s)
        data[ptr++] = Math.max(0, Math.min(255, Math.round(fbm * 255)))
        data[ptr++] = Math.max(0, Math.min(255, Math.round(w0(q, r, s) * 255)))
        data[ptr++] = Math.max(0, Math.min(255, Math.round(w1(q, r, s) * 255)))
        data[ptr++] = Math.max(0, Math.min(255, Math.round(w2(q, r, s) * 255)))
      }
    }
  }
  cachedCellsData = data
  return data
}

export function createCellsTexture(): THREE.Data3DTexture {
  const data = generateCellsData()
  const tex = new THREE.Data3DTexture(data, CELLS_N, CELLS_N, CELLS_N)
  tex.format = THREE.RGBAFormat
  tex.type = THREE.UnsignedByteType
  tex.minFilter = THREE.LinearFilter
  tex.magFilter = THREE.LinearFilter
  tex.wrapS = THREE.RepeatWrapping
  tex.wrapT = THREE.RepeatWrapping
  tex.wrapR = THREE.RepeatWrapping
  tex.needsUpdate = true
  return tex
}
