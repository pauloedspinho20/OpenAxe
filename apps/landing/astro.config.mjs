// @ts-check
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import react from '@astrojs/react'
import sitemap from '@astrojs/sitemap'
import { defineConfig } from 'astro/config'

const dir = import.meta.dirname

// OpenAxe sends no telemetry, and neither does its build. Astro reads this
// when it records a CLI event, which happens after this config is loaded, so
// setting it here works on every OS (an env prefix in the npm script would not
// on Windows, where plugin.yml runs `pnpm build`). CI already skips it.
process.env.ASTRO_TELEMETRY_DISABLED = '1'

// The one place the site's address lives: canonical URLs, Open Graph, the
// sitemap and robots.txt all derive from it (see src/components/Seo.astro).
const SITE = 'https://openaxe-site.pages.dev'

// issue #54: the root VERSION file is the one source of truth, mirrored into
// this package.json by `scripts/sync-version.mjs` (a CI drift guard). Read from
// here rather than ../../VERSION so the version never depends on the repo root.
const version = JSON.parse(readFileSync(resolve(dir, 'package.json'), 'utf8')).version

// CSS media queries can't use custom properties, so the design-token
// breakpoints are substituted at build time.
const MEDIA_WIDTHS = {
  '--mw-xxs': '320px',
  '--mw-xs': '496px',
  '--mw-sm': '640px',
  '--mw-md': '720px',
  '--mw-lg': '920px',
  '--mw-xl': '1200px',
  '--mw-xxl': '1600px',
}

const mediaVarReplace = {
  name: 'media-var-replace',
  enforce: /** @type {const} */ ('pre'),
  /**
   * @param {string} code
   * @param {string} id
   */
  transform(code, id) {
    const cleanId = id.split('?', 1)[0]
    if (!cleanId.endsWith('.css')) return
    let out = code
    for (const [name, value] of Object.entries(MEDIA_WIDTHS)) {
      out = out.replaceAll(`var(${name})`, value)
    }
    return out
  },
}

export default defineConfig({
  site: SITE,
  // Pages build to `download.html` etc. Cloudflare Pages serves them at
  // `/download` and redirects `/download.html` there, so URLs never end in a
  // slash or `.html`.
  trailingSlash: 'never',
  build: { format: 'file' },
  outDir: 'dist',
  publicDir: 'public',
  integrations: [
    react(),
    sitemap({
      filter: (page) => !page.endsWith('/404'),
    }),
  ],
  vite: {
    define: {
      __OPENAXE_VERSION__: JSON.stringify(version),
    },
    plugins: [mediaVarReplace],
  },
})
