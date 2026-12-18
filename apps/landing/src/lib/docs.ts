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
