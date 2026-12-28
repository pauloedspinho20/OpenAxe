// @vitest-environment node
import { existsSync, readFileSync } from 'node:fs'
import { dirname, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { expect, it } from 'vitest'

const SRC = dirname(fileURLToPath(import.meta.url))
const STATIC_IMPORT = /^(?:import|export)\s+(?!type\b)(?:[^'"()]*?\sfrom\s+)?['"]([^'"]+)['"]/gm

/** Packages reached from `entry` through static imports, each with the path that leads to it. */
function staticPackages(entry: string): Map<string, string> {
  const packages = new Map<string, string>()
  const seen = new Set([entry])
  const queue: Array<{ file: string; trail: string }> = [{ file: entry, trail: '' }]
  for (let next = queue.shift(); next; next = queue.shift()) {
    const trail = `${next.trail} > ${relative(SRC, next.file)}`
    for (const [, spec] of readFileSync(next.file, 'utf8').matchAll(STATIC_IMPORT)) {
      if (!spec!.startsWith('.') && !spec!.startsWith('@/')) {
        if (!packages.has(spec!)) packages.set(spec!, trail)
        continue
      }
      const base = spec!.startsWith('@/')
        ? resolve(SRC, spec!.slice(2))
        : resolve(next.file, '..', spec!)
      const file = [base, `${base}.ts`, `${base}.tsx`, `${base}/index.ts`].find(
        (path) => /\.tsx?$/.test(path) && existsSync(path),
      )
      if (!file || seen.has(file)) continue
      seen.add(file)
      queue.push({ file, trail })
    }
  }
  return packages
}

// Issue #767 / #798: one static import is enough to put these back into the first download.
it('starts without alphaTab, three.js, driver.js or @mlc-ai/web-llm', () => {
  const packages = staticPackages(resolve(SRC, 'main.tsx'))
  expect(packages.has('react')).toBe(true)
  const heavy = [...packages].filter(([name]) =>
    /^(@coderline\/alphatab|three|driver\.js|@mlc-ai\/web-llm)(\/|$)/.test(name),
  )
  expect(heavy).toEqual([])
})
