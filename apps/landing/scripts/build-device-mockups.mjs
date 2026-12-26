#!/usr/bin/env node
/**
 * Puts app screens (src/assets/devices/*.webp) in device frames and writes the
 * mockups (src/assets/screenshots/device-*.webp, transparent WebP) that
 * src/data/mediaManifest.json lists with a `device` field.
 *
 *   node scripts/build-device-mockups.mjs            # rebuild every mockup
 *
 * The screens are taken by `capture-screenshots.mjs --group=devices`, which
 * then runs this. Run it alone after changing a frame in device-frames.mjs.
 */
import { readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import sharp from 'sharp'
import { composeScene, DEVICES, frameScreen, TRIO } from './device-frames.mjs'

const landingDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const repoRoot = path.resolve(landingDir, '../..')

/** Widths in pixels: about twice the largest size a page shows them at. */
const WIDTHS = { mac: 2000, ipad: 1600, iphone: 800 }
const MAX_BYTES = 250 * 1024

/** The file an app screen is kept in. */
export const screenFile = (screen) => path.join(landingDir, 'src/assets/devices', `${screen}.webp`)

export async function buildMockups(shots) {
  for (const { id, file, device } of shots) {
    const png =
      device.length === 1
        ? (
            await frameScreen(
              device[0].frame,
              screenFile(device[0].screen),
              WIDTHS[device[0].frame],
            )
          ).png
        : await composeScene(
            TRIO.canvas,
            device.map(({ frame, screen }) => ({
              frame,
              screen: screenFile(screen),
              ...TRIO.places[frame],
            })),
          )
    const webp = await sharp(png).webp({ quality: 84, alphaQuality: 90, effort: 5 }).toBuffer()
    if (webp.length > MAX_BYTES)
      throw new Error(`${id} is ${Math.round(webp.length / 1024)} KB, over ${MAX_BYTES / 1024} KB`)
    await writeFile(path.join(repoRoot, file), webp)
    console.log(`[mockups] wrote ${file} (${(webp.length / 1024).toFixed(1)} KB)`)
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const manifest = JSON.parse(
    await readFile(path.join(landingDir, 'src/data/mediaManifest.json'), 'utf8'),
  )
  const shots = manifest.shots.filter((shot) => shot.device)
  for (const { id, device } of shots)
    for (const { frame } of device)
      if (!DEVICES[frame]) throw new Error(`${id}: no frame "${frame}"`)
  await buildMockups(shots)
}
