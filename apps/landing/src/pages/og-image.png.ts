/** The home page's sharing card. Links shared before /og/ existed use this address. */
import type { APIRoute } from 'astro'
import { renderOgImage } from '../lib/og'
import { getOgCards } from '../lib/ogCards'

export const GET: APIRoute = async () => {
  const png = await renderOgImage((await getOgCards()).get('')!)
  return new Response(new Uint8Array(png), { headers: { 'content-type': 'image/png' } })
}
