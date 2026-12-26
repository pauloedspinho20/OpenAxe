/**
 * Sharing cards, drawn once at build: /og/<page path>.png for every page in
 * lib/ogCards.ts, and larger versions of a few to post by hand:
 * /og/social/<name>-square.png and -tall.png, and /og/github.png, which is
 * uploaded in the repository's settings (GitHub has no API for it).
 * The home page's card is /og-image.png.
 */
import type { APIRoute, GetStaticPaths } from 'astro'
import { OG_HEIGHT, OG_WIDTH, renderOgImage, type OgCard } from '../../lib/og'
import { getOgCards } from '../../lib/ogCards'

type Props = {
  card: OgCard
  size: { width: number; height: number }
}

export const getStaticPaths = (async () => {
  const cards = await getOgCards()
  const size = { width: OG_WIDTH, height: OG_HEIGHT }
  const paths: { params: { slug: string }; props: Props }[] = []
  const add = (slug: string, props: Props) => paths.push({ params: { slug }, props })
  for (const [slug, card] of cards) {
    if (slug !== '') add(slug, { card, size })
    if (slug !== '' && !slug.startsWith('features/')) continue
    const name = slug.split('/').pop() || 'home'
    add(`social/${name}-square`, { card, size: { width: 1080, height: 1080 } })
    add(`social/${name}-tall`, { card, size: { width: 1080, height: 1920 } })
  }
  add('github', { card: cards.get('')!, size: { width: 1280, height: 640 } })
  return paths
}) satisfies GetStaticPaths

export const GET: APIRoute = async ({ props, params }) => {
  const { card, size } = props as Props
  const png = await renderOgImage(card, size).catch((cause: unknown) => {
    throw new Error(`Drawing the sharing card "${params.slug}" failed`, { cause })
  })
  return new Response(new Uint8Array(png), { headers: { 'content-type': 'image/png' } })
}
