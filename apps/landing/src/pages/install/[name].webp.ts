/**
 * App screens that the web app's manifest.webmanifest lists as install
 * screenshots, at addresses that don't change. They are served from here
 * because everything in apps/web/public also ships in the desktop app and
 * plugin, which don't use them.
 */
import { readFile } from 'node:fs/promises'
import path from 'node:path'
import type { APIRoute } from 'astro'
import { LANDING_DIR } from '../../lib/og'

const SCREENS: Record<string, string> = {
  desktop: 'mac-rig',
  'phone-rig': 'iphone-rig',
  'phone-theory': 'iphone-theory',
}

export const getStaticPaths = () => Object.keys(SCREENS).map((name) => ({ params: { name } }))

export const GET: APIRoute = async ({ params }) => {
  const file = path.join(LANDING_DIR, 'src/assets/devices', `${SCREENS[params.name!]}.webp`)
  return new Response(new Uint8Array(await readFile(file)), {
    headers: { 'content-type': 'image/webp' },
  })
}
