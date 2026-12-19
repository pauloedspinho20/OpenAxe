/**
 * Helpers for the /for use-case pages. Their Markdown can't import STATS, so
 * a count is written as `{stats.effects}` and filled in here: the site never
 * states a number the app's registries don't back.
 */
import { STATS } from '../data/stats'

const TOKEN = /\{stats\.([a-zA-Z]+)\}/g

/** Replaces every `{stats.<key>}` with STATS[key]; an unknown key throws, so a typo fails the build. */
export function fillStats(text: string, stats: Readonly<Record<string, string | number>> = STATS) {
  return text.replace(TOKEN, (_match, key: string) => {
    if (!Object.hasOwn(stats, key)) throw new Error(`Unknown stat "${key}" in "${text}"`)
    return String(stats[key])
  })
}

/** `/docs/a/b#c` → `docs/a/b`, the docs collection id it should match. */
export function docsIdOfHref(href: string): string | null {
  if (!href.startsWith('/docs')) return null
  return href.replace(/[#?].*$/, '').replace(/^\/|\/$/g, '') || 'docs'
}
