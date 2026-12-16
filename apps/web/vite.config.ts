/// <reference types="vitest/config" />
import { fileURLToPath, URL } from 'node:url'
import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import { alphaTab } from '@coderline/alphatab-vite'
import { mediaVarPlugin } from '../../packages/ui/scripts/mediaVarPlugin.mjs'

export default defineConfig({
  plugins: [
    react(),
    // Tab viewer/editor (issue #205/#206): copies alphaTab's Bravura font and
    // SoundFont into the build and wires its render/synth workers as same-
    // origin module workers, so they satisfy the CSP's worker-src 'self'.
    alphaTab(),
    {
      // The production build carries a strict Content-Security-Policy <meta> tag
      // (see index.html) that all three shells serve. Vite's dev server can't
      // satisfy it: it injects an inline React Refresh preamble (blocked by
      // `script-src 'self'`) and opens an HMR WebSocket. Strip the tag while
      // serving so `pnpm dev` and the Playwright dev-server run keep working;
      // it is still present in what `vite build` emits (and `vite preview`).
      name: 'strip-csp-in-dev',
      apply: 'serve',
      transformIndexHtml(html) {
        return html.replace(/\s*<meta\s+http-equiv="Content-Security-Policy"[\s\S]*?\/>/i, '')
      },
    },
    mediaVarPlugin(),
  ],
  resolve: {
    alias: {
      '@': fileURLToPath(new URL('./src', import.meta.url)),
    },
    dedupe: ['react', 'react-dom'],
  },
  test: {
    environment: 'jsdom',
    globals: true,
    setupFiles: ['./src/test/setup.ts'],
    // Heavy jsdom suites (e.g. PresetManager's 512-slot bank grid) exceed the
    // 5s default under parallel load and flake intermittently (issue #420 —
    // reproduced with `vitest run --maxWorkers=16` on an 8-core box).
    testTimeout: 10_000,
    // Keep CPU contention bounded so suite time measures the tests, not how
    // oversubscribed the machine is.
    maxWorkers: 4,
    exclude: ['**/node_modules/**', '**/e2e/**', '**/*.stories.*', '**/.claude/**'],
    coverage: {
      provider: 'v8',
      // The committed WASM glue in public/wasm-core is generated, not
      // hand-written source, so it's excluded from the regression gate.
      exclude: [
        '**/node_modules/**',
        '**/e2e/**',
        '**/*.stories.*',
        '**/.claude/**',
        'public/wasm-core/**',
      ],
      // Regression gate (issue #141): fail the local coverage run if apps/web
      // drops below these. Set a hair below the measured baseline so a single
      // flaky test can't trip it, while real coverage losses do.
      thresholds: {
        statements: 72,
        branches: 60,
        functions: 67,
        lines: 73,
      },
    },
  },
})
