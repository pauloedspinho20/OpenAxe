/**
 * The docs are two guides, the user guide and the developer guide, each a
 * top-level group in the sidebar config (astro.config.mjs). A page shows only
 * the sidebar of the guide it belongs to, and its previous/next links stay
 * inside that guide. Sidebar.astro draws the switch between the two.
 */
import { defineRouteMiddleware, type StarlightRouteData } from '@astrojs/starlight/route-data'
// Starlight's main entry declares `Astro.locals.starlightRoute`; route-data alone doesn't.
import type {} from '@astrojs/starlight'

type Entry = StarlightRouteData['sidebar'][number]
type Link = Extract<Entry, { type: 'link' }>

function links(entries: Entry[]): Link[] {
  return entries.flatMap((entry) => (entry.type === 'link' ? [entry] : links(entry.entries)))
}

export const onRequest = defineRouteMiddleware((context) => {
  const route = context.locals.starlightRoute
  const guide = route.sidebar.find(
    (entry) => entry.type === 'group' && links(entry.entries).some((link) => link.isCurrent),
  )
  if (!guide || guide.type !== 'group') return
  route.sidebar = guide.entries

  const pages = links(guide.entries)
  // build.format 'file' gives `/docs/rig.html`; pages are served at `/docs/rig`.
  for (const link of pages) link.href = link.href.replace(/\.html(?=#|$)/, '')
  const index = pages.findIndex((link) => link.isCurrent)
  route.pagination = {
    prev: index > 0 ? pages[index - 1] : undefined,
    next: index < pages.length - 1 ? pages[index + 1] : undefined,
  }
})
