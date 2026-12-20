/**
 * Link-preview cards (1200×630 PNG), rendered at build time. satori lays the
 * card out and turns its text into paths with the bundled font, so the result
 * is the same on any machine; sharp rasterizes that SVG.
 *
 * The palette is the dark theme's tokens (packages/ui/tokens/colors.css),
 * written out because satori can't read CSS variables.
 */
import { existsSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import path from 'node:path'
import satori from 'satori'
import sharp from 'sharp'

export const OG_WIDTH = 1200
export const OG_HEIGHT = 630

const C = {
  chassis: '#101010',
  panel: '#1a1a1a',
  seam: 'rgba(255,255,255,0.12)',
  ink1: '#eeece6',
  ink2: '#8f8d86',
  ink3: '#57564f',
  gold: '#d2bc96',
  accent: '#ff5a1f',
  led: '#5fdc7a',
}

/**
 * apps/landing. Astro bundles this module before running it, so
 * `import.meta.url` doesn't point here; builds and tests run in the package.
 */
export const LANDING_DIR = existsSync(path.resolve('astro.config.mjs'))
  ? process.cwd()
  : path.resolve('apps/landing')
const landing = (file: string) => path.join(LANDING_DIR, file)

let assets: Promise<{ regular: Buffer; bold: Buffer; logo: string }> | undefined

/** The font and logo, read once per build. */
function loadAssets() {
  assets ??= (async () => {
    // satori reads TTF/OTF/WOFF, not WOFF2.
    const font = (weight: number) =>
      readFile(
        landing(
          `node_modules/@fontsource/jetbrains-mono/files/jetbrains-mono-latin-${weight}-normal.woff`,
        ),
      )
    const [regular, bold, logo] = await Promise.all([
      font(400),
      font(700),
      readFile(landing('public/logo.svg')),
    ])
    return { regular, bold, logo: `data:image/svg+xml;base64,${logo.toString('base64')}` }
  })()
  return assets
}

/** A minimal element factory: satori takes React-shaped objects, no JSX needed. */
type Child = OgNode | string | null | false
interface OgNode {
  type: string
  props: Record<string, unknown> & { children?: Child | Child[] }
}
function h(type: string, style: Record<string, unknown>, ...children: Child[]): OgNode {
  return { type, props: { style, children: children.filter((c) => c !== null && c !== false) } }
}
function img(src: string, style: Record<string, unknown>): OgNode {
  return { type: 'img', props: { src, style } }
}

export interface OgCard {
  /** Small uppercase line above the title, e.g. "Features". */
  kicker: string
  title: string
  description?: string
  /** Absolute path to a screenshot to show on the right. */
  screenshot?: string
}

/** A screenshot as a JPEG data URI, sized for the card (satori can't read WebP). */
async function screenshotUri(file: string) {
  const jpeg = await sharp(file)
    .resize({ width: 1000 })
    .jpeg({ quality: 82, mozjpeg: true })
    .toBuffer()
  return `data:image/jpeg;base64,${jpeg.toString('base64')}`
}

/** Shorten to `max` characters at a word boundary. */
function clip(text: string, max: number) {
  if (text.length <= max) return text
  return `${text.slice(0, text.lastIndexOf(' ', max - 1))}…`
}

export async function renderOgImage(card: OgCard): Promise<Buffer> {
  const { regular, bold, logo } = await loadAssets()
  const shot = card.screenshot ? await screenshotUri(card.screenshot) : null
  const textWidth = shot ? 540 : 1000

  const tree = h(
    'div',
    {
      width: OG_WIDTH,
      height: OG_HEIGHT,
      display: 'flex',
      position: 'relative',
      overflow: 'hidden',
      backgroundColor: C.chassis,
      backgroundImage: `radial-gradient(circle at 85% 20%, rgba(255,90,31,0.16), rgba(16,16,16,0) 55%)`,
      color: C.ink1,
      fontFamily: 'JetBrains Mono',
    },
    shot &&
      h(
        'div',
        {
          position: 'absolute',
          left: 670,
          top: 110,
          width: 760,
          height: 475,
          display: 'flex',
          padding: 14,
          borderRadius: 18,
          backgroundColor: C.panel,
          border: `1px solid ${C.seam}`,
          boxShadow: '0 30px 60px rgba(0,0,0,0.6)',
        },
        img(shot, {
          width: 732,
          height: 457,
          objectFit: 'cover',
          objectPosition: 'left top',
          borderRadius: 8,
        }),
      ),
    h(
      'div',
      {
        display: 'flex',
        flexDirection: 'column',
        justifyContent: 'space-between',
        // satori sizes boxes content-box: width and height exclude the padding.
        padding: '60px 0 52px 72px',
        width: textWidth,
        height: OG_HEIGHT - 112,
      },
      h(
        'div',
        { display: 'flex', alignItems: 'center', gap: 18 },
        img(logo, { width: 64, height: 64 }),
        h(
          'div',
          { display: 'flex', fontSize: 34, fontWeight: 700, letterSpacing: 4 },
          h('span', { color: C.ink1 }, 'OPEN'),
          h('span', { color: C.gold }, 'AXE'),
        ),
      ),
      h(
        'div',
        { display: 'flex', flexDirection: 'column', gap: 22 },
        h(
          'div',
          {
            display: 'flex',
            alignItems: 'center',
            gap: 12,
            color: C.accent,
            fontSize: 22,
            letterSpacing: 4,
          },
          h('div', { width: 12, height: 12, borderRadius: 6, backgroundColor: C.accent }),
          card.kicker.toUpperCase(),
        ),
        h(
          'div',
          { fontSize: card.title.length > 32 ? 52 : 62, fontWeight: 700, lineHeight: 1.1 },
          clip(card.title, 70),
        ),
        card.description
          ? h(
              'div',
              { fontSize: 23, lineHeight: 1.45, color: C.ink2 },
              clip(card.description, shot ? 120 : 160),
            )
          : null,
      ),
      h(
        'div',
        { display: 'flex', alignItems: 'center', gap: 12, fontSize: 18, color: C.ink3 },
        h('div', { width: 10, height: 10, borderRadius: 5, backgroundColor: C.led }),
        'Free · Open source · Web · Desktop · Plugin',
      ),
    ),
  )

  const svg = await satori(tree as Parameters<typeof satori>[0], {
    width: OG_WIDTH,
    height: OG_HEIGHT,
    fonts: [
      { name: 'JetBrains Mono', data: regular, weight: 400, style: 'normal' },
      { name: 'JetBrains Mono', data: bold, weight: 700, style: 'normal' },
    ],
  })
  return sharp(Buffer.from(svg)).png({ compressionLevel: 9, palette: false }).toBuffer()
}
