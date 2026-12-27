/**
 * Starlight serves the docs collection from the site root, so every id gets a
 * `docs/` prefix: src/content/docs/help.md is /docs/help, and index.md is
 * /docs. Ids are what the sidebar in astro.config.mjs lists.
 */
export function docsId(entry: string): string {
  const path = entry
    .replace(/\.mdx?$/, '')
    .replace(/(^|\/)index$/, '')
    .toLowerCase()
  return path === '' ? 'docs' : `docs/${path}`
}

/** The two guides the docs are split into, as the sidebar's switch shows them. */
export const GUIDES = [
  { key: 'user', label: 'User guide', short: 'Users', href: '/docs' },
  { key: 'dev', label: 'Developer guide', short: 'Developers', href: '/docs/dev' },
] as const

export type Guide = (typeof GUIDES)[number]['key']

/** Which guide a docs page belongs to, from its id (`docs/dev/...` is the developer guide). */
export function guideOf(id: string): Guide {
  return id === 'docs/dev' || id.startsWith('docs/dev/') ? 'dev' : 'user'
}
