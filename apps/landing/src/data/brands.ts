/**
 * Brand marks shown on the site: where OpenAxe runs (browsers, operating
 * systems, plugin formats, mobile) and what it is built on. Paths come from
 * simple-icons (CC0, read at build time; nothing of it ships as JS) except
 * Windows, which simple-icons leaves out at Microsoft's request, so it is a
 * plain four-pane mark here. CLAP has no published logo and is drawn as text.
 *
 * Every mark is used nominatively: to say OpenAxe runs on, or is built with,
 * that product. None of these owners endorses OpenAxe.
 */
import {
  siAndroid,
  siApple,
  siAstro,
  siBitwig,
  siCloudflare,
  siCplusplus,
  siFirefoxbrowser,
  siGithub,
  siGooglechrome,
  siIos,
  siLinux,
  siMidi,
  siReact,
  siSafari,
  siSteinberg,
  siThreedotjs,
  siTypescript,
  siVite,
  siWebassembly,
  siWebgpu,
} from 'simple-icons'

export interface Brand {
  /** Product name, used as the accessible name and tooltip. */
  readonly title: string
  /** SVG path on a 24×24 box; null for a text mark. */
  readonly path: string | null
  /** Brand colour. Marks whose colour is black or near it show in the text colour instead. */
  readonly hex: string
}

const from = (icon: { title: string; path: string; hex: string }, title = icon.title): Brand => ({
  title,
  path: icon.path,
  hex: `#${icon.hex}`,
})

export const BRANDS = {
  chrome: from(siGooglechrome, 'Chrome'),
  firefox: from(siFirefoxbrowser, 'Firefox'),
  safari: from(siSafari),
  apple: from(siApple, 'macOS'),
  windows: {
    title: 'Windows',
    path: 'M1.5 1.5h9.75v9.75H1.5zm11.25 0h9.75v9.75h-9.75zM1.5 12.75h9.75v9.75H1.5zm11.25 0h9.75v9.75h-9.75z',
    hex: '#0078D4',
  },
  linux: from(siLinux),
  vst3: from(siSteinberg, 'VST3'),
  clap: { title: 'CLAP', path: null, hex: '#E8A33D' },
  au: from(siApple, 'Audio Units'),
  ios: from(siIos, 'iOS'),
  android: from(siAndroid),
  github: from(siGithub),
  cplusplus: from(siCplusplus, 'C++'),
  webassembly: from(siWebassembly),
  webgpu: from(siWebgpu),
  threejs: from(siThreedotjs, 'three.js'),
  react: from(siReact),
  typescript: from(siTypescript),
  astro: from(siAstro),
  vite: from(siVite),
  midi: from(siMidi, 'MIDI'),
  cloudflare: from(siCloudflare),
  bitwig: from(siBitwig, 'Bitwig Studio'),
} as const satisfies Record<string, Brand>

export type BrandId = keyof typeof BRANDS

/** A mark too dark to read on the dark chassis takes the text colour. */
export function brandTint(brand: Brand): string {
  const n = parseInt(brand.hex.slice(1), 16)
  const lum = 0.2126 * ((n >> 16) & 255) + 0.7152 * ((n >> 8) & 255) + 0.0722 * (n & 255)
  return lum < 48 ? 'currentColor' : brand.hex
}
