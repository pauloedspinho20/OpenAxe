/// <reference types="vitest/config" />
import { getViteConfig } from 'astro/config'

// Unit tests for the site's pure logic (src/lib). Astro's Vite config keeps
// imports resolving the way the build resolves them.
export default getViteConfig({
  test: {
    include: ['src/**/*.test.ts'],
    environment: 'node',
  },
})
