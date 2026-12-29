/** Ink colours: random pairs, and the ramp that mixes two inks like paint. */
import * as THREE from 'three'

type Rgb = [number, number, number]

/** Saturated ink pigments in order around the colour wheel. */
const INK_WHEEL = [
  '#ffd400',
  '#ff8c00',
  '#ff3d08',
  '#e8052c',
  '#ec0a78',
  '#a312d6',
  '#4d1cff',
  '#0a24e6',
  '#0074ff',
  '#00b2e6',
  '#00bfa0',
  '#00b04c',
  '#86d400',
] as const

const TURN = Math.PI * 2
const clamp01 = (v: number) => Math.min(Math.max(v, 0), 1)
const mapRgb = (c: Rgb, f: (v: number) => number): Rgb => [f(c[0]), f(c[1]), f(c[2])]

/** '#rrggbb' to linear RGB. */
function hexToLinear(hex: string): Rgb {
  const c = new THREE.Color(hex)
  return [c.r, c.g, c.b]
}

function linearToOklab([r, g, b]: Rgb): Rgb {
  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b)
  const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b)
  const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b)
  return [
    0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s,
    1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s,
    0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s,
  ]
}

function oklabToLinear(L: number, a: number, b: number): Rgb {
  const l = (L + 0.3963377774 * a + 0.2158037573 * b) ** 3
  const m = (L - 0.1055613458 * a - 0.0638541728 * b) ** 3
  const s = (L - 0.0894841775 * a - 1.291485548 * b) ** 3
  return [
    4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
    -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
    -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s,
  ]
}

function toLch(rgb: Rgb): Rgb {
  const [L, a, b] = linearToOklab(rgb)
  return [L, Math.hypot(a, b), Math.atan2(b, a)]
}

/** Lowers the chroma until the colour fits into sRGB. */
function lchToLinear(L: number, chroma: number, h: number): Rgb {
  for (let C = chroma; C > 0.004; C *= 0.96) {
    const rgb = oklabToLinear(L, C * Math.cos(h), C * Math.sin(h))
    if (rgb.every((v) => v > -0.004 && v < 1.004)) return mapRgb(rgb, clamp01)
  }
  return [L ** 3, L ** 3, L ** 3]
}

function wheelColor(at: number): string {
  const n = INK_WHEEL.length
  const i = Math.floor(at) % n
  const f = at - Math.floor(at)
  const a = linearToOklab(hexToLinear(INK_WHEEL[i]!))
  const b = linearToOklab(hexToLinear(INK_WHEEL[(i + 1) % n]!))
  const mix = (k: 0 | 1 | 2) => a[k] + (b[k] - a[k]) * f
  const rgb = mapRgb(oklabToLinear(mix(0), mix(1), mix(2)), clamp01)
  return `#${new THREE.Color().setRGB(...rgb).getHexString()}`
}

/** Two saturated inks that are never close in hue. */
export function randomInks(random: () => number = Math.random): [string, string] {
  const n = INK_WHEEL.length
  const first = random() * n
  return [wheelColor(first), wheelColor((first + n * (0.27 + random() * 0.46)) % n)]
}

export const RAMP_SIZE = 64

/**
 * Linear RGBA for every mix of two inks: the first row is dense ink, the second
 * diluted. Mixes follow the painter's wheel, so yellow and blue make green.
 */
export function mixRamp(inkA: string, inkB: string): Float32Array {
  const out = new Float32Array(RAMP_SIZE * 2 * 4)
  const a = toLch(hexToLinear(inkA))
  const b = toLch(hexToLinear(inkB))
  let turn = b[2] - a[2]
  turn -= Math.round(turn / TURN) * TURN
  for (let i = 0; i < RAMP_SIZE; i++) {
    const k = i / (RAMP_SIZE - 1)
    const between = 4 * k * (1 - k)
    const deep = lchToLinear(
      (a[0] + (b[0] - a[0]) * k) * (1 - 0.1 * between),
      (a[1] + (b[1] - a[1]) * k) * (1 - 0.08 * between),
      a[2] + turn * k,
    )
    // Diluted ink looks lighter
    const thin = mapRgb(deep, (v) => Math.min(1, v ** 0.8 * 0.94 + 0.006))
    out.set([...deep, 1], i * 4)
    out.set([...thin, 1], (RAMP_SIZE + i) * 4)
  }
  return out
}

/** Light that passes through an ink takes its colour, so yellow turns orange in the folds. */
export function absorption(ink: string): Rgb {
  return mapRgb(hexToLinear(ink), (v) => 1.5 - 0.9 * v ** 0.4)
}
