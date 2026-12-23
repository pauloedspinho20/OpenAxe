/** The recipe of the lacquer block: one row of texels, skin to heart. */
import { Color } from 'three'

import type { MatterPalette } from './palettes'

export const LAYER_WIDTH = 2048
/** From this depth in, everything is metal leaf. */
const HEART = 0.74
const SKIN = 0.062
/** Two hairlines of metal in the skin: [depth, width]. */
const SKIN_LINES = [
  [0.034, 0.0042],
  [0.0502, 0.0022],
] as const

function mulberry32(seed: number) {
  let s = seed
  return () => {
    s = (s + 0x6d2b79f5) | 0
    let t = Math.imul(s ^ (s >>> 15), 1 | s)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

/** Fills `out` with sRGB colour and, in alpha, the metal mask. */
export function buildLayers(
  palette: MatterPalette,
  sheetCount: number,
  goldAmount: number,
  out: Uint8Array,
) {
  const stops = [
    palette.outerColor,
    palette.stop1Color,
    palette.stop2Color,
    palette.stop3Color,
    palette.stop4Color,
  ].map((hex) => new Color(hex))
  const metalLeaf = new Color(palette.metalColor)
  const color = new Color()
  const ramp = (k: number) => {
    const x = Math.min(0.9999, Math.max(0, k)) * (stops.length - 1)
    const i = Math.floor(x)
    const f = x - i
    color.copy(stops[i]!).lerp(stops[i + 1]!, f * f * (3 - 2 * f))
  }

  const random = mulberry32(12)
  const sheets = Array.from({ length: sheetCount + 1 }, () => ({
    drift: (random() - 0.5) * 0.1,
    lip: random() < goldAmount ? 0.055 + random() * 0.05 : 0,
    thread: random() < 0.45 * goldAmount ? 0.3 + random() * 0.4 : -1,
  }))

  for (let x = 0; x < LAYER_WIDTH; x++) {
    const d = (x + 0.5) / LAYER_WIDTH
    const id = Math.floor(d * sheetCount)
    const f = d * sheetCount - id
    const sheet = sheets[id]!
    let metal = false
    if (d < SKIN) {
      ramp(0)
      metal = SKIN_LINES.some(([at, width]) => d > at && d < at + width)
    } else if (d > HEART) {
      metal = f <= 0.97
      if (!metal) ramp(0)
    } else {
      // Silk: the colour glides inside a sheet and jumps a little at its lip.
      const t = (d - SKIN) / (HEART - SKIN)
      ramp(Math.max(0.03, Math.pow(t, 0.85) + sheet.drift + (f - 0.5) * 0.16))
      color.multiplyScalar(0.72 + 0.42 * f)
      metal =
        (sheet.lip > 0 && f > 0.86 - sheet.lip && f < 0.86) ||
        (sheet.thread > 0 && Math.abs(f - sheet.thread) < 0.012)
    }
    if (metal) color.copy(metalLeaf)
    color.convertLinearToSRGB()
    out[x * 4] = Math.min(255, color.r * 255)
    out[x * 4 + 1] = Math.min(255, color.g * 255)
    out[x * 4 + 2] = Math.min(255, color.b * 255)
    out[x * 4 + 3] = metal ? 255 : 0
  }
}
