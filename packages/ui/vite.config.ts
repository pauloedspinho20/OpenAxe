/// <reference types="vitest/config" />
import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import { mediaVarPlugin } from './scripts/mediaVarPlugin.mjs'

export default defineConfig({
  plugins: [react(), mediaVarPlugin()],
  test: {
    environment: 'jsdom',
    globals: true,
    setupFiles: ['./src/test/setup.ts'],
    exclude: ['**/node_modules/**', '**/*.stories.*'],
  },
})
