import type { APIRoute } from 'astro'
// `?raw` keeps the file byte-for-byte: the web app's update check reads this
// URL cross-origin (VITE_LANDING_URL) and expects exactly the generated manifest.
import manifest from '../generated/releases.json?raw'

export const GET: APIRoute = () =>
  new Response(manifest, { headers: { 'Content-Type': 'application/json' } })
