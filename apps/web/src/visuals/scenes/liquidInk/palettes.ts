/**
 * Colour palettes and OKLab / OKLCH conversion helpers for Liquid Ink.
 * Each palette has seven stops across the paint, plus an accent, deep ink and
 * light milk. Adapted from Sabo Sugi's Liquid Ink CodePen.
 */
import * as THREE from 'three'

export interface InkPalette {
  readonly stops: readonly [string, string, string, string, string, string, string]
  readonly accent: string
  readonly deep: string
  readonly light: string
}

export const PALETTES: Readonly<Record<string, InkPalette>> = {
  'Galactic Ink': {
    stops: ['#040a6a', '#0636b0', '#0668c0', '#0c8cbc', '#46b8b6', '#f3a253', '#f04e60'],
    accent: '#2b8a26',
    deep: '#0b0218',
    light: '#a8e6f2',
  },
  'Dreamy Paint': {
    stops: ['#173f86', '#2a86c8', '#4fd6ee', '#8d86dc', '#bb45c6', '#e8178f', '#ff6d86'],
    accent: '#b6ee4e',
    deep: '#0a1230',
    light: '#e6f7ff',
  },
  'Lava Night': {
    stops: ['#12061f', '#3b0c4c', '#8a1250', '#d8283c', '#ff661c', '#ffb531', '#ffe6a0'],
    accent: '#2456d8',
    deep: '#050208',
    light: '#fff3d6',
  },
  'Molten Gold': {
    stops: ['#0b1018', '#14333f', '#1c6a68', '#a8672a', '#e2a53c', '#f5d58c', '#fff3d8'],
    accent: '#b0311f',
    deep: '#040507',
    light: '#fffaf0',
  },
  'Emerald Lagoon': {
    stops: ['#04262a', '#07584f', '#0f9273', '#42cf9b', '#aeeec4', '#f5e4a6', '#f08e5c'],
    accent: '#3a57d6',
    deep: '#01100f',
    light: '#f2fff6',
  },
  Ultraviolet: {
    stops: ['#10063a', '#3414a0', '#5f2be6', '#9b43f4', '#e256e6', '#ff83b4', '#ffd0a8'],
    accent: '#28d8e6',
    deep: '#060114',
    light: '#f3e6ff',
  },
  'Cotton Candy': {
    stops: ['#6f86f0', '#92bdff', '#c4e6ff', '#f3cdf0', '#ff9ccf', '#ff7ba4', '#ffc48e'],
    accent: '#8eeccb',
    deep: '#3b2f86',
    light: '#ffffff',
  },
  Opal: {
    stops: ['#27506c', '#5fa9b6', '#b8e4da', '#f7ecd4', '#f7bca4', '#dc8cbc', '#8b80d2'],
    accent: '#f2d15e',
    deep: '#122036',
    light: '#fffdf8',
  },
  'Acid Pop': {
    stops: ['#2a1391', '#1f6bff', '#19d6d0', '#c8f030', '#ffd91f', '#ff7a2a', '#ff2f8e'],
    accent: '#ff52d9',
    deep: '#0b0533',
    light: '#fbffe6',
  },
  'Ink and Milk': {
    stops: ['#07080d', '#1d222c', '#535b69', '#9da4ae', '#d6dade', '#f1ede4', '#ffffff'],
    accent: '#1f49ff',
    deep: '#020306',
    light: '#ffffff',
  },
  'Arctic Aurora': {
    stops: ['#06122e', '#0b3a5e', '#0f7f86', '#2fd3a0', '#a4f5c0', '#9a7df0', '#e07be0'],
    accent: '#ff7eb2',
    deep: '#02060f',
    light: '#eafff6',
  },
  'Tropical Sunset': {
    stops: ['#24135e', '#6a1f8f', '#c42a86', '#ff4f63', '#ff8a3d', '#ffc94a', '#35c9c0'],
    accent: '#1f7fe0',
    deep: '#0d0526',
    light: '#fff4d9',
  },
  Peacock: {
    stops: ['#04233a', '#065a78', '#0a8c94', '#12a67a', '#6cc24a', '#c9a43a', '#f0dc9a'],
    accent: '#5a2fb4',
    deep: '#020d16',
    light: '#eafbe8',
  },
  'Copper Patina': {
    stops: ['#20130f', '#5c2a1c', '#a84f2a', '#dd8a55', '#f2c7a0', '#7fc9b6', '#2f8f88'],
    accent: '#2b6fb0',
    deep: '#0a0504',
    light: '#fff3e4',
  },
  'Ruby Velvet': {
    stops: ['#1c0410', '#5a0a24', '#a30f35', '#dc2b4c', '#f2738a', '#f7bda8', '#fbe8d6'],
    accent: '#ff9a5e',
    deep: '#0a0106',
    light: '#fff5ee',
  },
  'Midnight Orchid': {
    stops: ['#0c0a24', '#27205e', '#4f35a0', '#8a4fc4', '#c783dc', '#ecc0e6', '#f8e6d2'],
    accent: '#2cc4cf',
    deep: '#04030d',
    light: '#fdf3ff',
  },
  'Blue Porcelain': {
    stops: ['#0a1f66', '#1544b0', '#3f7fe0', '#8fbaf2', '#d3e4f8', '#f6f4ee', '#e9d3a8'],
    accent: '#ffb45c',
    deep: '#050d30',
    light: '#ffffff',
  },
  'Sakura Mist': {
    stops: ['#5a3350', '#a0567c', '#dc87a4', '#f6b9c6', '#fbe3dc', '#cfe0c4', '#8fb79c'],
    accent: '#e5566f',
    deep: '#2a1428',
    light: '#fffaf6',
  },
  'Citrus Splash': {
    stops: ['#0b6e5a', '#2fae5e', '#a3d93a', '#f4ee4a', '#ffc22e', '#ff8636', '#ff5a5f'],
    accent: '#22b8d6',
    deep: '#033028',
    light: '#fffde8',
  },
  'Desert Rose': {
    stops: ['#3a1c2e', '#7c3448', '#b9584f', '#e08f6a', '#f1c69c', '#e6b0ae', '#7aa3a6'],
    accent: '#2f6f8a',
    deep: '#170a12',
    light: '#fff3e6',
  },
}

const tempColor = new THREE.Color()

/** Converts an sRGB hex colour to OKLab (L, a, b) in `out`. */
export function toOklab(hex: string, out: THREE.Vector3): THREE.Vector3 {
  const { r, g, b } = tempColor.set(hex)
  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b)
  const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b)
  const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b)
  return out.set(
    0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s,
    1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s,
    0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s,
  )
}

/** Converts an OKLCH colour to an in-gamut `#rrggbb` hex string by reducing chroma. */
export function oklchToHex(L: number, C: number, H: number): string {
  for (let chroma = C; ; chroma *= 0.94) {
    const a = chroma * Math.cos(H)
    const b = chroma * Math.sin(H)
    const l = (L + 0.3963377774 * a + 0.2158037573 * b) ** 3
    const m = (L - 0.1055613458 * a - 0.0638541728 * b) ** 3
    const s = (L - 0.0894841775 * a - 1.291485548 * b) ** 3
    const rgb: [number, number, number] = [
      4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
      -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
      -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s,
    ]
    if (chroma < 0.004 || rgb.every((x) => x >= -0.0005 && x <= 1.0005)) {
      return (
        '#' +
        tempColor
          .setRGB(
            Math.min(Math.max(rgb[0], 0), 1),
            Math.min(Math.max(rgb[1], 0), 1),
            Math.min(Math.max(rgb[2], 0), 1),
          )
          .getHexString()
      )
    }
  }
}

/** Generates a random harmonious 7-stop palette in OKLCH space. */
export function randomPalette(rand: () => number = Math.random): InkPalette {
  const start = rand() * Math.PI * 2
  const direction = rand() < 0.5 ? -1 : 1
  const span = ((0.35 + 0.75 * rand()) * Math.PI * 2) / 2
  const jump = 0.55 + 0.7 * rand()
  const jumpAt = 3 + Math.floor(rand() * 3)
  const dark = 0.24 + 0.12 * rand()
  const bright = 0.74 + 0.12 * rand()
  const chroma = 0.13 + 0.08 * rand()
  const stops = Array.from({ length: 7 }, (_, i) => {
    const t = i / 6
    const hue = start + direction * (span * t + (i >= jumpAt ? jump * Math.PI : 0))
    return oklchToHex(
      dark + (bright - dark) * Math.min(t * 1.35, 1) - (t > 0.8 ? 0.1 * rand() : 0),
      chroma + 0.06 * Math.sin(t * Math.PI),
      hue,
    )
  }) as unknown as InkPalette['stops']
  return {
    stops,
    accent: oklchToHex(0.62 + 0.2 * rand(), 0.2, start + direction * (span * 0.5 + Math.PI)),
    deep: oklchToHex(0.12, 0.05, start - direction * 0.3),
    light: oklchToHex(0.95, 0.03, start + direction * span * 0.4),
  }
}
