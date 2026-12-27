/**
 * Sharing cards (1200×630 PNG by default), rendered at build time. satori lays
 * the text out and turns it into paths with the bundled font, so the result is
 * the same on any machine; sharp rasterizes it over the picture. Which card a
 * page gets is decided in ogCards.ts.
 *
 * The palette is the dark theme's tokens (packages/ui/tokens/colors.css),
 * written out because satori can't read CSS variables.
 */
import { existsSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import path from 'node:path'
import satori from 'satori'
import sharp from 'sharp'
import { composeScene, DEVICES, frameScreen, type DeviceId } from '../../scripts/device-frames.mjs'

export const OG_WIDTH = 1200
export const OG_HEIGHT = 630

const C = {
  chassis: '#101010',
  ink1: '#eeece6',
  ink2: '#a3a199',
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

/** JetBrains Mono: every character is this many ems wide. */
const CHAR = 0.6
/** Nothing important closer to the edge than this. */
const MARGIN = 60
/** The smallest text on a card: still readable when it is shown 400 px wide. */
const SMALL = 22

export interface OgCard {
  /** Small uppercase line above the title, e.g. "Features". */
  kicker: string
  title: string
  /** Shown whole, or up to the last sentence that fits, or not at all. */
  description?: string
  /** What the picture is of. A card without one gets the logo. */
  picture?: OgPicture
}

export type OgPicture =
  /** An image file: a device mockup, a full-page screenshot or a cropped one. */
  | { file: string }
  /** App screens in devices, back to front, in a canvas of this size. */
  | {
      canvas: { width: number; height: number }
      items: { frame: DeviceId; screen: string; left: number; top: number; width: number }[]
    }

let assets: Promise<{ regular: Buffer; bold: Buffer; lockup: string; logo: Buffer }> | undefined

/** The font and logos, read once per build. */
function loadAssets() {
  assets ??= (async () => {
    // satori reads TTF/OTF/WOFF, not WOFF2.
    const font = (weight: number) =>
      readFile(
        landing(
          `node_modules/@fontsource/jetbrains-mono/files/jetbrains-mono-latin-${weight}-normal.woff`,
        ),
      )
    const [regular, bold, lockup, logo] = await Promise.all([
      font(400),
      font(700),
      readFile(landing('../../brand/openaxe-lockup-on-dark.svg')),
      readFile(landing('public/logo.svg')),
    ])
    const png = await sharp(lockup, { density: 144 }).resize({ height: 112 }).png().toBuffer()
    return { regular, bold, lockup: `data:image/png;base64,${png.toString('base64')}`, logo }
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

/** Breaks `text` into lines of at most `max` characters; null if a word is longer. */
export function wrap(text: string, max: number): string[] | null {
  const lines: string[] = []
  let line = ''
  for (const word of text.split(/\s+/)) {
    if (word.length > max) return null
    if (line && line.length + 1 + word.length > max) {
      lines.push(line)
      line = word
    } else line = line ? `${line} ${word}` : word
  }
  if (line) lines.push(line)
  return lines
}

/** The largest title size that fits `width` in at most `maxLines` lines. */
function fitTitle(title: string, width: number, sizes: number[], maxLines: number) {
  for (const size of sizes) {
    const lines = wrap(title, Math.floor(width / (size * CHAR)))
    if (lines && lines.length <= maxLines) return { size, lines }
  }
  throw new Error(`The title "${title}" doesn't fit on a sharing card`)
}

/** As many whole sentences of `text` as fit in `maxLines`, never part of one. */
export function fitSentences(text: string, chars: number, maxLines: number): string[] {
  const sentences = text.match(/[^.!?]+(?:[.!?](?!\s|$)[^.!?]*)*[.!?]*\s*/g) ?? [text]
  for (let n = sentences.length; n > 0; n--) {
    const lines = wrap(sentences.slice(0, n).join('').trim(), chars)
    if (lines && lines.length <= maxLines) return lines
  }
  return []
}

interface Box {
  left: number
  top: number
  width: number
  height: number
}
interface Layer {
  input: Buffer
  left: number
  top: number
}

const transparent = (width: number, height: number) =>
  sharp({ create: { width, height, channels: 4, background: '#00000000' } })

/** A picture with rounded corners and a thin edge. */
async function panel(picture: Buffer, width: number, height: number) {
  const rect = (attrs: string) =>
    Buffer.from(
      `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}"><rect x="1" y="1" width="${width - 2}" height="${height - 2}" rx="14" ${attrs}/></svg>`,
    )
  return sharp(await sharp(picture).resize(width, height).ensureAlpha().png().toBuffer())
    .composite([
      { input: rect('fill="#fff"'), blend: 'dest-in' },
      { input: rect('fill="none" stroke="#fff" stroke-opacity="0.2" stroke-width="2"') },
    ])
    .png()
    .toBuffer()
}

/**
 * Where the dialog is in a full-page screenshot, or null when none is open. The
 * app dims the page behind a dialog, which shows in the corner, and centres the
 * dialog, so its edges are where the brightness drops on the way out.
 */
async function findDialog(file: string) {
  const meta = await sharp(file).metadata()
  const width = 1440
  const height = Math.round((width * meta.height) / meta.width)
  const pixels = await sharp(file)
    .greyscale()
    .resize(width, height, { kernel: 'nearest' })
    .raw()
    .toBuffer()
  const at = (x: number, y: number) => pixels[y * width + x]
  if (at(4, 4) > 10) return null
  const cx = width / 2
  const cy = height / 2
  const bright = (value: (i: number) => number) => {
    const values = Array.from({ length: 120 }, (_, i) => value(i - 60)).sort((a, b) => a - b)
    return values[60] >= 15
  }
  /** Steps from the centre until four dark lines in a row. */
  const reach = (limit: number, lit: (step: number) => boolean) => {
    let dark = 0
    let step = 0
    for (; step < limit && dark < 4; step++) dark = lit(step) ? 0 : dark + 1
    return step - dark
  }
  const column = (sign: number) =>
    reach(cx, (n) => bright((i) => at(Math.min(cx + sign * n, width - 1), cy + i)))
  const row = (sign: number) =>
    reach(cy, (n) => bright((i) => at(cx + i, Math.min(cy + sign * n, height - 1))))
  const halfWidth = Math.min(column(-1), column(1))
  const halfHeight = Math.min(row(-1), row(1))
  if (halfWidth < 100 || halfHeight < 100) return null
  const k = meta.width / width
  return {
    left: Math.round((cx - halfWidth) * k),
    top: Math.round((cy - halfHeight) * k),
    width: Math.round(halfWidth * 2 * k),
    height: Math.round(halfHeight * 2 * k),
  }
}

/** The largest size with this aspect ratio that fits the box. */
function inside(aspect: number, box: { width: number; height: number }) {
  const width = Math.min(box.width, box.height * aspect)
  return { width: Math.round(width), height: Math.round(width / aspect) }
}

/** The card's picture, placed in `box`. On wide cards some run off an edge. */
async function pictureLayer(
  picture: OgPicture,
  box: Box,
  canvas: { width: number; height: number },
): Promise<Layer> {
  const stacked = canvas.height >= canvas.width
  /** Room for a picture that may run off the right edge of a wide card. */
  const wide = stacked ? box : { width: box.width + 260, height: box.height }
  let png: Buffer
  let size: { width: number; height: number }

  if ('canvas' in picture) {
    size = inside(picture.canvas.width / picture.canvas.height, box)
    png = await sharp(await composeScene(picture.canvas, picture.items))
      .resize(size.width, size.height)
      .png()
      .toBuffer()
  } else {
    const meta = await sharp(picture.file).metadata()
    const aspect = meta.width / meta.height
    const { viewport, width, height } = DEVICES.mac
    const isPage =
      meta.width === viewport.width * viewport.scale &&
      meta.height === viewport.height * viewport.scale
    const dialog = isPage ? await findDialog(picture.file) : null
    if (path.basename(picture.file).startsWith('device-')) {
      // On a wide card a phone fills the width and runs off the bottom.
      size =
        aspect < 1 && !stacked
          ? { width: 400, height: Math.round(400 / aspect) }
          : inside(aspect, box)
      png = await sharp(picture.file).resize(size.width, size.height).png().toBuffer()
    } else if (isPage && !dialog) {
      size = inside(width / height, wide)
      png = (await frameScreen('mac', picture.file, size.width)).png
    } else {
      const source = dialog
        ? await sharp(picture.file).extract(dialog).png().toBuffer()
        : await readFile(picture.file)
      const shape = dialog ? dialog.width / dialog.height : aspect
      size = inside(shape, shape > 1.4 ? wide : box)
      png = await panel(source, size.width, size.height)
    }
  }

  const centred = (start: number, room: number, length: number) =>
    length > room ? start : start + Math.round((room - length) / 2)
  const left = centred(box.left, box.width, size.width)
  const top = centred(box.top, box.height, size.height)
  // sharp refuses layers that reach past the canvas, so cut them there.
  const cut = {
    left: 0,
    top: 0,
    width: Math.min(size.width, canvas.width - left),
    height: Math.min(size.height, canvas.height - top),
  }
  return { input: await sharp(png).extract(cut).png().toBuffer(), left, top }
}

/** The dark chassis: a faint grid and an orange glow behind the picture. */
const background = (width: number, height: number) =>
  Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}">
  <defs>
    <pattern id="grid" width="40" height="40" patternUnits="userSpaceOnUse"><path d="M40 0H0V40" fill="none" stroke="#fff" stroke-opacity="0.035"/></pattern>
    <radialGradient id="glow" cx="0.8" cy="${width > height ? 0.45 : 0.75}" r="0.6"><stop offset="0" stop-color="${C.accent}" stop-opacity="0.2"/><stop offset="1" stop-color="${C.accent}" stop-opacity="0"/></radialGradient>
  </defs>
  <rect width="100%" height="100%" fill="${C.chassis}"/><rect width="100%" height="100%" fill="url(#grid)"/><rect width="100%" height="100%" fill="url(#glow)"/>
</svg>`)

/**
 * Draws a card. Wide ones have the text on the left and the picture on the
 * right; square and tall ones have the picture under the text.
 */
export async function renderOgImage(
  card: OgCard,
  { width, height } = { width: OG_WIDTH, height: OG_HEIGHT },
): Promise<Buffer> {
  const { regular, bold, lockup, logo } = await loadAssets()
  const stacked = height >= width
  const textWidth = stacked ? width - MARGIN * 2 : 530
  const title = fitTitle(
    card.title,
    textWidth,
    stacked ? [92, 80, 68, 58, 50] : [72, 62, 54, 48, 42],
    stacked ? 3 : 4,
  )
  const body = stacked ? 30 : 24
  const titleHeight = title.lines.length * title.size * 1.12
  // A square card keeps its room for the picture.
  const room = stacked
    ? height > width
      ? 170
      : 0
    : height - MARGIN * 2 - 56 - 30 - 70 - 50 - titleHeight
  const description = card.description
    ? fitSentences(
        card.description,
        Math.floor(textWidth / (body * CHAR)),
        Math.floor(room / (body * 1.4)),
      )
    : []

  const line = (text: string, style: Record<string, unknown>) =>
    h('div', { display: 'flex', whiteSpace: 'pre', ...style }, text)
  const textBlock = h(
    'div',
    { display: 'flex', flexDirection: 'column' },
    h(
      'div',
      { display: 'flex', alignItems: 'center', color: C.accent, fontSize: SMALL, letterSpacing: 3 },
      h('div', {
        width: 12,
        height: 12,
        marginRight: 12,
        borderRadius: 6,
        backgroundColor: C.accent,
      }),
      card.kicker.toUpperCase(),
    ),
    h(
      'div',
      { display: 'flex', flexDirection: 'column', marginTop: 18 },
      ...title.lines.map((text) =>
        line(text, { fontSize: title.size, fontWeight: 700, lineHeight: 1.12 }),
      ),
    ),
    description.length > 0 &&
      h(
        'div',
        { display: 'flex', flexDirection: 'column', marginTop: 18, color: C.ink2 },
        ...description.map((text) => line(text, { fontSize: body, lineHeight: 1.4 })),
      ),
  )
  const tree = h(
    'div',
    {
      width,
      height,
      display: 'flex',
      flexDirection: 'column',
      justifyContent: 'space-between',
      boxSizing: 'border-box',
      padding: MARGIN,
      color: C.ink1,
      fontFamily: 'JetBrains Mono',
    },
    h(
      'div',
      { display: 'flex', flexDirection: 'column' },
      { type: 'img', props: { src: lockup, style: { height: 56, width: 272 } } },
      stacked && h('div', { display: 'flex', marginTop: 44 }, textBlock),
    ),
    !stacked && textBlock,
    h(
      'div',
      { display: 'flex', alignItems: 'center', fontSize: SMALL, color: C.ink2 },
      h('div', {
        width: 10,
        height: 10,
        marginRight: 12,
        borderRadius: 5,
        backgroundColor: C.led,
      }),
      stacked ? 'Free and open source · Web · Desktop · Plugin' : 'Free and open source',
    ),
  )
  const text = await satori(tree as Parameters<typeof satori>[0], {
    width,
    height,
    fonts: [
      { name: 'JetBrains Mono', data: regular, weight: 400, style: 'normal' },
      { name: 'JetBrains Mono', data: bold, weight: 700, style: 'normal' },
    ],
  })

  const textBottom =
    MARGIN + 56 + 44 + 30 + 18 + titleHeight + 18 + description.length * body * 1.4 + 40
  const box: Box = stacked
    ? {
        left: MARGIN,
        top: Math.round(textBottom),
        width: width - MARGIN * 2,
        height: Math.round(height - textBottom - MARGIN - 60),
      }
    : { left: 630, top: 70, width: width - 630 - 40, height: height - 140 }
  let layer: Layer
  if (card.picture) layer = await pictureLayer(card.picture, box, { width, height })
  else {
    const size = Math.min(box.width, box.height, 460)
    layer = {
      input: await sharp(logo, { density: 144 }).resize(size, size).png().toBuffer(),
      left: box.left + Math.round((box.width - size) / 2),
      top: box.top + Math.round((box.height - size) / 2),
    }
  }

  const flat = await transparent(width, height)
    .composite([{ input: background(width, height) }, layer, { input: Buffer.from(text) }])
    .png()
    .toBuffer()
  // 256 colours with dithering: a third of the size, with no visible change.
  return sharp(flat)
    .removeAlpha()
    .png({ compressionLevel: 9, palette: true, quality: 92, effort: 7 })
    .toBuffer()
}
