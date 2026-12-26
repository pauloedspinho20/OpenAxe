/**
 * The device frames around app screens, drawn here rather than taken from a
 * manufacturer: plain dark bodies with the right proportions and no logos.
 * Used by build-device-mockups.mjs, by the capture script (the screen sizes)
 * and by the sharing cards (src/lib/og.ts).
 *
 * No imports of local files and no `import.meta.url`: Astro bundles this.
 */
import sharp from 'sharp'

/**
 * @typedef {'mac' | 'ipad' | 'iphone'} DeviceId
 * @typedef {{
 *   viewport: { width: number, height: number, scale: number, touch: boolean,
 *     insets: { top?: number, bottom?: number } },
 *   width: number, height: number,
 *   screen: { x: number, y: number, radius: number },
 *   body: string, over: string,
 * }} Device
 */

const RIM = 'rgba(255,255,255,0.28)'
const GRADIENTS = `<defs>
  <linearGradient id="body" x1="0" y1="0" x2="1" y2="1">
    <stop offset="0" stop-color="#3a3a3a"/><stop offset="0.45" stop-color="#1c1c1c"/><stop offset="1" stop-color="#2a2a2a"/>
  </linearGradient>
  <linearGradient id="deck" x1="0" y1="0" x2="0" y2="1">
    <stop offset="0" stop-color="#4a4a4a"/><stop offset="0.2" stop-color="#2c2c2c"/><stop offset="1" stop-color="#121212"/>
  </linearGradient>
</defs>`

/** A slab: metal rim, then the black glass around the screen. */
const slab = (w, h, r, rim, x = 0, y = 0) =>
  `<rect x="${x + 1}" y="${y + 1}" width="${w - 2}" height="${h - 2}" rx="${r}" fill="url(#body)" stroke="${RIM}" stroke-width="2"/>
   <rect x="${x + rim}" y="${y + rim}" width="${w - rim * 2}" height="${h - rim * 2}" rx="${r - rim}" fill="#060606"/>`

/** Sizes are in CSS pixels of the screen. @type {Record<DeviceId, Device>} */
export const DEVICES = {
  mac: {
    viewport: { width: 1440, height: 900, scale: 2, touch: false, insets: {} },
    width: 1680,
    height: 980,
    screen: { x: 120, y: 22, radius: 8 },
    body: `${slab(1480, 952, 30, 5, 100, 0)}
      <path d="M0 946H1680V956Q1680 978 1640 978H40Q0 978 0 956Z" fill="url(#deck)" stroke="${RIM}" stroke-width="1.5"/>
      <path d="M720 946H960Q956 960 938 960H742Q724 960 720 946Z" fill="#0c0c0c"/>`,
    over: '',
  },
  ipad: {
    viewport: {
      width: 1210,
      height: 834,
      scale: 2,
      touch: true,
      insets: { top: 24, bottom: 20 },
    },
    width: 1270,
    height: 894,
    screen: { x: 30, y: 30, radius: 22 },
    body: slab(1270, 894, 50, 6),
    // No home indicator: the app's bottom toolbars reach the edge here.
    over: '',
  },
  iphone: {
    viewport: {
      width: 402,
      height: 874,
      scale: 3,
      touch: true,
      insets: { top: 62, bottom: 34 },
    },
    width: 434,
    height: 906,
    screen: { x: 16, y: 16, radius: 54 },
    body: slab(434, 906, 69, 6),
    over: `<rect x="155" y="30" width="124" height="36" rx="18" fill="#000"/><rect x="147" y="877" width="140" height="5" rx="2.5" fill="#eeece6" fill-opacity="0.75"/>`,
  },
}

const svg = (device, content, width, height) =>
  Buffer.from(
    `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${device.width} ${device.height}">${GRADIENTS}${content}</svg>`,
  )

/**
 * `screen` (an image file or buffer) inside a device, as a transparent PNG
 * `width` pixels wide.
 * @param {DeviceId} id
 * @param {string | Buffer} screen
 * @param {number} width
 * @returns {Promise<{ png: Buffer, width: number, height: number }>}
 */
export async function frameScreen(id, screen, width) {
  const device = DEVICES[id]
  const k = width / device.width
  const height = Math.round(device.height * k)
  const { x, y, radius } = device.screen
  const w = Math.round(device.viewport.width * k)
  const h = Math.round(device.viewport.height * k)
  const mask = Buffer.from(
    `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}"><rect width="${w}" height="${h}" rx="${radius * k}"/></svg>`,
  )
  const picture = await sharp(screen)
    .resize(w, h, { fit: 'cover', position: 'top' })
    .ensureAlpha()
    .composite([{ input: mask, blend: 'dest-in' }])
    .png()
    .toBuffer()
  const png = await sharp(svg(device, device.body, width, height))
    .composite([
      { input: picture, left: Math.round(x * k), top: Math.round(y * k) },
      { input: svg(device, device.over, width, height), left: 0, top: 0 },
    ])
    .png()
    .toBuffer()
  return { png, width, height }
}

/**
 * Framed devices on one transparent canvas, back to front, each casting a soft
 * shadow on the ones behind it.
 * @param {{ width: number, height: number }} canvas
 * @param {{ frame: DeviceId, screen: string | Buffer, left: number, top: number, width: number }[]} items
 */
export async function composeScene(canvas, items) {
  const layers = []
  for (const [i, item] of items.entries()) {
    const { png, width, height } = await frameScreen(item.frame, item.screen, item.width)
    if (i > 0) {
      const pad = 60
      const alpha = await sharp(png).extractChannel('alpha').linear(0.6, 0).toBuffer()
      const shadow = await sharp({
        create: { width, height, channels: 3, background: '#000' },
      })
        .joinChannel(alpha)
        .extend({ top: pad, bottom: pad, left: pad, right: pad, background: '#00000000' })
        .png()
        .toBuffer()
      // Kept inside the canvas: sharp refuses layers that are larger than it.
      const blurred = await sharp({
        create: { ...canvas, channels: 4, background: '#00000000' },
      })
        .composite([{ input: shadow, left: item.left - pad, top: item.top - pad + 12 }])
        .png()
        .toBuffer()
      layers.push({ input: await sharp(blurred).blur(18).png().toBuffer(), left: 0, top: 0 })
    }
    layers.push({ input: png, left: item.left, top: item.top })
  }
  return sharp({ create: { ...canvas, channels: 4, background: '#00000000' } })
    .composite(layers)
    .png()
    .toBuffer()
}

/** Where each device stands in the picture of all three, in a 2000 px wide canvas. */
export const TRIO = {
  canvas: { width: 2000, height: 1130 },
  places: {
    mac: { left: 170, top: 0, width: 1660 },
    ipad: { left: 0, top: 560, width: 800 },
    iphone: { left: 1690, top: 480, width: 306 },
  },
}
