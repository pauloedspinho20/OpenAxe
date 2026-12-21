/**
 * Landing (marketing/download) site URLs and project donation links, used by
 * the About dialog, update banner, and release manifest check.
 *
 * Configurable per deployment via `VITE_LANDING_URL` (see `.env.example`);
 * defaults to the production landing. Trailing slashes are stripped so the
 * derived URLs below stay single-slashed.
 */
export const LANDING_URL = (
  (import.meta.env.VITE_LANDING_URL as string | undefined)?.trim() ||
  'https://openaxe-site.pages.dev'
).replace(/\/+$/, '')

/**
 * Landing's download page — the update banner's "Download" link. Builds from
 * before #673 point at `/#download`, which the home page still anchors.
 */
export const LANDING_DOWNLOAD_URL = `${LANDING_URL}/download`

/** Landing's full releases archive page (`/releases.html` before #672; it 301s here). */
export const LANDING_RELEASES_URL = `${LANDING_URL}/download`

export const LANDING_DOCS_URL = `${LANDING_URL}/docs`
export const LANDING_CHANGELOG_URL = `${LANDING_URL}/changelog`
export const LANDING_ROADMAP_URL = `${LANDING_URL}/roadmap`
export const LANDING_BLOG_URL = `${LANDING_URL}/blog`
export const LANDING_COMPATIBILITY_URL = `${LANDING_URL}/compatibility`
export const LANDING_COMMUNITY_URL = `${LANDING_URL}/community`
export const LANDING_REPORT_BUG_URL = `${LANDING_URL}/docs/help/report-a-bug`
export const LANDING_SUPPORT_URL = `${LANDING_URL}/support`

export const GITHUB_SPONSORS_URL = 'https://github.com/sponsors/pauloedspinho20'
export const BUY_ME_A_COFFEE_URL = 'https://buymeacoffee.com/hotdogtor'

/**
 * Release manifest emitted by the landing build (see
 * apps/landing/src/pages/releases-data.json.ts) as a static file, which
 * Cloudflare Pages serves with `access-control-allow-origin: *`.
 */
export const RELEASES_MANIFEST_URL = `${LANDING_URL}/releases-data.json`
