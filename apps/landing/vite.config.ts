import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'

// Root-relative base: the landing lives at the root of the site (Cloudflare
// Pages), not under /OpenAxe/ on GitHub Pages.
const base = '/'
const dir = import.meta.dirname

// issue #54: the root VERSION file is the one source of truth. The landing
// shell used to hardcode the version in three places and they all rotted to
// 0.2.8 — the JSON-LD `softwareVersion` crawlers read was still advertising
// it while the site served 0.4.1.
//
// Read from this package's own package.json rather than ../../VERSION.
// `scripts/sync-version.mjs --check` is a CI drift guard that holds every
// package.json equal to the root VERSION, so the two are the same value — but
// this path never leaves apps/, which matters because Cloudflare Pages builds
// from a configured root directory. Reaching up to the repo root broke its
// build while GitHub Actions was unaffected.
const version = JSON.parse(readFileSync(resolve(dir, 'package.json'), 'utf8')).version as string

export default defineConfig({
  base,
  publicDir: 'public',
  // The hero imports the cymatics backdrop from apps/web/src/visuals/hero:
  // resolve its React and three.js to the same copies as the landing's own.
  resolve: { dedupe: ['react', 'react-dom', 'three'] },
  define: {
    __OPENAXE_VERSION__: JSON.stringify(version),
  },
  build: {
    outDir: 'dist',
    emptyOutDir: true,
    rollupOptions: {
      input: {
        main: resolve(dir, 'index.html'),
        releases: resolve(dir, 'releases.html'),
        vendors: resolve(dir, 'vendors.html'),
      },
    },
  },
  plugins: [
    react(),
    {
      // Publish the release manifest the landing already renders as a static
      // JSON file, so the web app's update check can read it cross-origin
      // (Cloudflare Pages serves it with `access-control-allow-origin: *`).
      // The repo is private, so the web app can't use the unauthenticated
      // GitHub API. Emitted in addition to being bundled into the page.
      name: 'emit-releases-manifest',
      generateBundle() {
        this.emitFile({
          type: 'asset',
          fileName: 'releases-data.json',
          source: readFileSync(resolve(dir, 'src/generated/releases.json'), 'utf8'),
        })
      },
    },
    {
      // Replaces %OPENAXE_VERSION% in the HTML shells. Covers the JSON-LD
      // softwareVersion (never updated at runtime, so this is the only thing
      // crawlers and link previews ever see) and the header badge's initial
      // text, which main.ts later overwrites from the release manifest but
      // which is what renders before hydration and with JS disabled.
      name: 'inject-version',
      transformIndexHtml(html) {
        return html.replace(/%OPENAXE_VERSION%/g, version)
      },
    },
    {
      name: 'media-var-replace',
      enforce: 'pre',
      transform(code, id) {
        const cleanId = id.split('?', 1)[0]
        if (cleanId.endsWith('.css')) {
          return code
            .replace(/var\(--mw-xxs\)/g, '320px')
            .replace(/var\(--mw-xs\)/g, '496px')
            .replace(/var\(--mw-sm\)/g, '640px')
            .replace(/var\(--mw-md\)/g, '720px')
            .replace(/var\(--mw-lg\)/g, '920px')
            .replace(/var\(--mw-xl\)/g, '1200px')
            .replace(/var\(--mw-xxl\)/g, '1600px')
        }
      },
    },
  ],
})
