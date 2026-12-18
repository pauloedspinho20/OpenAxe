#!/usr/bin/env node
// Writes repo content the landing site needs into apps/landing/src/generated/,
// so the site builds from committed, reviewable files (docs/plans/
// landing-overhaul.md §4.1, §7). Today: the help tours.
//
//   generated/tours.json — every tour in apps/web/src/onboarding/tourCatalog.ts
//   (id, title, description, view). The landing maps each id to exactly one
//   docs page (apps/landing/src/data/tourDocs.ts) and a test fails if one is
//   missing, so a new tour can't ship without a guide.
//
// The catalog imports app state (zustand stores), so it's read as text: each
// entry of the TOUR_CATALOG array is an object literal with string fields.
//
// Usage:
//   node scripts/sync-landing-docs.mjs          # write
//   node scripts/sync-landing-docs.mjs --check  # exit 1 if a file is stale
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)))
const CATALOG = join(ROOT, 'apps/web/src/onboarding/tourCatalog.ts')
const OUT_DIR = join(ROOT, 'apps/landing/src/generated')
const CHECK = process.argv.includes('--check')

function fail(message) {
  console.error(`sync-landing-docs: ${message}`)
  process.exit(1)
}

/** One string field (single-quoted, may be wrapped onto the next line) of an entry. */
function field(entry, name) {
  const m = entry.match(new RegExp(`\\b${name}:\\s*'((?:[^'\\\\]|\\\\.)*)'`))
  return m ? m[1].replace(/\\'/g, "'") : undefined
}

export function readTours(source) {
  const start = source.indexOf('export const TOUR_CATALOG')
  if (start === -1) fail(`TOUR_CATALOG not found in ${relative(ROOT, CATALOG)}`)
  // The array literal, not the `readonly TourDefinition[]` type before it.
  const assign = source.indexOf('= [', start)
  if (assign === -1) fail('TOUR_CATALOG is not an array literal')
  const open = assign + 2
  let depth = 0
  let end = -1
  for (let i = open; i < source.length; i++) {
    if (source[i] === '[') depth++
    else if (source[i] === ']' && --depth === 0) {
      end = i
      break
    }
  }
  const body = source.slice(open + 1, end)
  // Split on the top-level `{ … }` objects of the array.
  const entries = []
  depth = 0
  let from = -1
  for (let i = 0; i < body.length; i++) {
    if (body[i] === '{') {
      if (depth === 0) from = i
      depth++
    } else if (body[i] === '}' && --depth === 0) {
      entries.push(body.slice(from, i + 1))
    }
  }
  const tours = entries.map((entry) => {
    const id = field(entry, 'id')
    const title = field(entry, 'title')
    if (!id || !title) fail(`a TOUR_CATALOG entry has no id or title:\n${entry.slice(0, 200)}`)
    const tour = { id, title, description: field(entry, 'description') ?? '' }
    const view = field(entry, 'viewId')
    return view ? { ...tour, view } : tour
  })
  if (tours.length === 0) fail('TOUR_CATALOG has no entries')
  return tours
}

const outputs = [
  {
    path: join(OUT_DIR, 'tours.json'),
    content: `${JSON.stringify(readTours(readFileSync(CATALOG, 'utf8')), null, 2)}\n`,
  },
]

let stale = 0
for (const { path, content } of outputs) {
  const current = existsSync(path) ? readFileSync(path, 'utf8') : ''
  if (current === content) continue
  if (CHECK) {
    console.error(`sync-landing-docs: ${relative(ROOT, path)} is out of date`)
    stale++
  } else {
    writeFileSync(path, content)
    console.log(`sync-landing-docs: wrote ${relative(ROOT, path)}`)
  }
}
if (stale > 0) fail('run `node scripts/sync-landing-docs.mjs` and commit the result')
if (CHECK) console.log('sync-landing-docs: generated files are up to date')
