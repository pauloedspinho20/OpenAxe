/**
 * Two things happen to every docs page's data here: its search and sharing tags
 * are completed (see fixHead), and its sidebar is cut down to its own guide.
 *
 * The docs are two guides, the user guide and the developer guide, each a
 * top-level group in the sidebar config (astro.config.mjs). A page shows only
 * the sidebar of the guide it belongs to, and its previous/next links stay
 * inside that guide. Sidebar.astro draws the switch between the two.
 */
import { defineRouteMiddleware, type StarlightRouteData } from '@astrojs/starlight/route-data'
// Starlight's main entry declares `Astro.locals.starlightRoute`; route-data alone doesn't.
import type {} from '@astrojs/starlight'
import { ogImageFor } from '../lib/ogCards'

type Entry = StarlightRouteData['sidebar'][number]
type Link = Extract<Entry, { type: 'link' }>

function links(entries: Entry[]): Link[] {
  return entries.flatMap((entry) => (entry.type === 'link' ? [entry] : links(entry.entries)))
}

// build.format 'file' gives `/docs/rig.html`; pages are served at `/docs/rig`.
const withoutHtml = (href: string) => href.replace(/\.html(?=#|$)/, '')

/**
 * Starlight builds the canonical and og:url from the file name, so they end in
 * `.html`, an address that redirects to the one the sitemap lists. Name the
 * served address instead, and add the image tags Seo.astro gives other pages.
 */
async function fixHead(id: string, head: StarlightRouteData['head'], site: URL | undefined) {
  for (const { attrs } of head) {
    if (attrs?.rel === 'canonical') attrs.href = withoutHtml(String(attrs.href))
    if (attrs?.property === 'og:url') attrs.content = withoutHtml(String(attrs.content))
  }
  const card = await ogImageFor(id)
  const image = new URL(card.image, site).href
  const og = {
    'og:image': image,
    'og:image:width': '1200',
    'og:image:height': '630',
    'og:image:alt': card.alt,
  }
  for (const [property, content] of Object.entries(og))
    head.push({ tag: 'meta', attrs: { property, content }, content: '' })
  for (const [name, content] of Object.entries({
    'twitter:image': image,
    'twitter:image:alt': card.alt,
  }))
    head.push({ tag: 'meta', attrs: { name, content }, content: '' })
}

export const onRequest = defineRouteMiddleware(async (context) => {
  const route = context.locals.starlightRoute
  await fixHead(route.id, route.head, context.site)

  const guide = route.sidebar.find(
    (entry) => entry.type === 'group' && links(entry.entries).some((link) => link.isCurrent),
  )
  if (!guide || guide.type !== 'group') return
  route.sidebar = guide.entries

  const pages = links(guide.entries)
  for (const link of pages) link.href = withoutHtml(link.href)
  const index = pages.findIndex((link) => link.isCurrent)
  route.pagination = {
    prev: index > 0 ? pages[index - 1] : undefined,
    next: index < pages.length - 1 ? pages[index + 1] : undefined,
  }
})
