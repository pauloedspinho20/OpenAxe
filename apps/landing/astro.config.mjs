// @ts-check
import { cpSync, existsSync, readFileSync } from 'node:fs'
import { extname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import react from '@astrojs/react'
import sitemap from '@astrojs/sitemap'
import starlight from '@astrojs/starlight'
import { defineConfig } from 'astro/config'
import { rehypeA11y } from './src/lib/rehypeA11y'

const dir = import.meta.dirname

// OpenAxe sends no telemetry, and neither does its build. Astro reads this
// when it records a CLI event, which happens after this config is loaded, so
// setting it here works on every OS (an env prefix in the npm script would not
// on Windows, where plugin.yml runs `pnpm build`). CI already skips it.
process.env.ASTRO_TELEMETRY_DISABLED = '1'

// The one place the site's address lives: canonical URLs, Open Graph, the
// sitemap and robots.txt all derive from it (see src/components/Seo.astro).
const SITE = 'https://openaxe-site.pages.dev'
const GITHUB_URL = 'https://github.com/pauloedspinho20/OpenAxe'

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

/** /og-preview, a page with every sharing card, on the dev server only. */
const ogPreview = {
  name: 'og-preview',
  hooks: {
    /** @param {{ command: string, injectRoute: (route: { pattern: string, entrypoint: string }) => void }} options */
    'astro:config:setup': ({ command, injectRoute }) => {
      if (command === 'dev')
        injectRoute({ pattern: '/og-preview', entrypoint: './src/dev/OgPreview.astro' })
    },
  },
}

// The playable rig on the home page is the web app's own RIG view
// (apps/web/src/embed/RigEmbed.tsx). Its engine loads the WASM core and the
// DI loops from fixed root paths, so the site serves the app's copies at the
// same paths: straight from apps/web/public in dev, copied into dist at build.
const WEB_PUBLIC = resolve(dir, '../web/public')
const APP_ASSET_DIRS = ['wasm-core', 'di-samples']
const ASSET_TYPES = {
  '.wasm': 'application/wasm',
  '.js': 'text/javascript',
  '.wav': 'audio/wav',
}

/** @type {import('astro').AstroIntegration} */
const appAssets = {
  name: 'openaxe-app-assets',
  hooks: {
    'astro:server:setup': ({ server }) => {
      server.middlewares.use((req, res, next) => {
        const path = decodeURIComponent((req.url ?? '').split('?')[0] ?? '')
        const dirName = APP_ASSET_DIRS.find((d) => path.startsWith(`/${d}/`))
        if (!dirName || path.includes('..')) return next()
        const file = join(WEB_PUBLIC, path)
        if (!existsSync(file)) return next()
        const type = /** @type {Record<string, string>} */ (ASSET_TYPES)[extname(file)]
        if (type) res.setHeader('Content-Type', type)
        res.end(readFileSync(file))
      })
    },
    'astro:build:done': ({ dir: outDir }) => {
      const out = fileURLToPath(outDir)
      for (const d of APP_ASSET_DIRS) {
        const from = join(WEB_PUBLIC, d)
        if (existsSync(from)) cpSync(from, join(out, d), { recursive: true })
      }
    },
  },
}

export default defineConfig({
  site: SITE,
  markdown: {
    rehypePlugins: [rehypeA11y],
  },
  // Pages build to `download.html` etc. Cloudflare Pages serves them at
  // `/download` and redirects `/download.html` there, so URLs never end in a
  // slash or `.html`.
  trailingSlash: 'never',
  build: { format: 'file' },
  outDir: 'dist',
  publicDir: 'public',
  integrations: [
    ogPreview,
    // The user guide at /docs (src/content/docs/), re-skinned through the
    // overrides in src/starlight/ and the token mapping in styles/docs.css.
    // Pinned to a minor in package.json: overrides can break across minors.
    starlight({
      title: 'OpenAxe Docs',
      description: 'How to install, set up and play OpenAxe, the free open-source guitar rig.',
      // English only for now; `root` keeps URLs unprefixed and lets locales
      // be added later without moving pages.
      defaultLocale: 'root',
      locales: { root: { label: 'English', lang: 'en' } },
      favicon: '/favicon.svg',
      editLink: { baseUrl: `${GITHUB_URL}/edit/dev/apps/landing/` },
      lastUpdated: true,
      // The site has its own 404 (phase 8 of #671); Starlight's would claim /404.
      disable404Route: true,
      routeMiddleware: './src/starlight/routeData.ts',
      customCss: ['./src/styles/docs.css'],
      // Wrap long commands instead of scrolling: a scrolling block needs a
      // keyboard stop to be readable without a mouse.
      expressiveCode: { defaultProps: { wrap: true } },
      head: [
        { tag: 'meta', attrs: { name: 'color-scheme', content: 'dark light' } },
        { tag: 'meta', attrs: { name: 'theme-color', content: '#101010' } },
        { tag: 'link', attrs: { rel: 'apple-touch-icon', href: '/icons/openaxe-180.png' } },
      ],
      components: {
        Header: './src/starlight/Header.astro',
        Sidebar: './src/starlight/Sidebar.astro',
        MobileMenuFooter: './src/starlight/MobileMenuFooter.astro',
        PageTitle: './src/starlight/PageTitle.astro',
        Pagination: './src/starlight/Pagination.astro',
        Footer: './src/starlight/Footer.astro',
        ThemeProvider: './src/starlight/ThemeProvider.astro',
        ThemeSelect: './src/starlight/ThemeSelect.astro',
      },
      // Every page needs an entry here. Effects pages are listed from their
      // folder (ordered by `sidebar.order`); tourDocs.test.ts checks each help
      // tour has a page and effects.test.ts each effect.
      // Two guides, each with its own sidebar: src/starlight/routeData.ts shows
      // only the guide the page belongs to, and Sidebar.astro switches between them.
      sidebar: [
        {
          label: 'User guide',
          items: [
            { label: 'Overview', link: '/docs' },
            {
              label: 'Getting started',
              items: [
                'docs/getting-started',
                'docs/getting-started/browser',
                'docs/getting-started/desktop',
                'docs/getting-started/plugin',
                'docs/getting-started/first-sound',
              ],
            },
            { label: 'Set up', items: ['docs/audio-setup', 'docs/settings', 'docs/your-data'] },
            {
              label: 'The rig',
              items: [
                'docs/rig',
                'docs/rig/grid-and-cabling',
                'docs/rig/block-details',
                'docs/rig/global-mixer',
                'docs/presets-and-scenes',
              ],
            },
            {
              label: 'Amps & cabs',
              items: ['docs/amps-and-cabs', 'docs/amps-and-cabs/tone3000'],
            },
            {
              label: 'Effects',
              collapsed: true,
              items: [{ autogenerate: { directory: 'effects' } }],
            },
            {
              label: 'Control',
              items: ['docs/control/midi', 'docs/control/tuner', 'docs/control/camera'],
            },
            {
              label: 'Practice',
              items: [
                'docs/practice/theory',
                'docs/practice/tabs',
                'docs/practice/player',
                'docs/practice/shortcuts',
              ],
            },
            {
              label: 'Create',
              items: ['docs/synth', 'docs/p-synth', 'docs/looper', 'docs/visuals', 'docs/capture'],
            },
            {
              label: 'Help',
              items: ['docs/help', 'docs/help/troubleshooting', 'docs/help/report-a-bug'],
            },
          ],
        },
        {
          label: 'Developer guide',
          items: [
            {
              label: 'Start here',
              items: [
                { label: 'Overview', link: '/docs/dev' },
                'docs/dev/building',
                'docs/dev/landing-a-change',
                'docs/dev/testing',
              ],
            },
            {
              label: 'The codebase',
              items: ['docs/dev/repo-map', 'docs/dev/architecture', 'docs/dev/contributing'],
            },
            {
              label: 'Engine and shells',
              items: [
                'docs/dev/core',
                'docs/dev/core-abi',
                'docs/dev/param-schema',
                'docs/dev/bridge',
                'docs/dev/desktop',
                'docs/dev/plugin',
              ],
            },
            {
              label: 'How to',
              items: ['docs/dev/adding-an-effect', 'docs/dev/visuals-scenes'],
            },
            {
              label: 'Internals',
              items: ['docs/dev/capture-training', 'docs/dev/synth-internals'],
            },
            {
              label: 'Reference',
              items: ['docs/dev/ci-and-releases', 'docs/dev/known-issues', 'docs/dev/licenses'],
            },
          ],
        },
      ],
    }),
    react(),
    appAssets,
    sitemap({
      filter: (page) => !page.endsWith('/404'),
    }),
  ],
  vite: {
    define: {
      __OPENAXE_VERSION__: JSON.stringify(version),
    },
    plugins: [mediaVarReplace],
    resolve: {
      // The embedded app modules import through `@/` (see tsconfig.json).
      alias: { '@': resolve(dir, '../web/src') },
      dedupe: ['react', 'react-dom'],
    },
  },
})
