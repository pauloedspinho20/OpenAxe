#!/usr/bin/env node
// Writes repo content the landing site needs into apps/landing/src, so the
// site builds from committed, reviewable files (docs/plans/
// landing-overhaul.md §4.1, §7):
//
//   generated/tours.json — every tour in apps/web/src/onboarding/tourCatalog.ts
//   (id, title, description, view). The landing maps each id to exactly one
//   docs page (apps/landing/src/data/tourDocs.ts) and a test fails if one is
//   missing, so a new tour can't ship without a guide.
//
//   content/docs/dev/<slug>.md — the developer docs that live in the repo
//   (SYNCED_DOCS below), so GitHub and the site never disagree. Each copy gets
//   Starlight frontmatter and a "generated" comment, loses its `# Title` (the
//   page title comes from the frontmatter), and has its relative links
//   rewritten: to the synced page when there is one, otherwise to the file on
//   GitHub. Edit the source, then run this script.
//
// The catalog imports app state (zustand stores), so it's read as text: each
// entry of the TOUR_CATALOG array is an object literal with string fields.
//
// Usage:
//   node scripts/sync-landing-docs.mjs          # write
//   node scripts/sync-landing-docs.mjs --check  # exit 1 if a file is stale
import { existsSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs'
import { dirname, join, posix, relative } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)))
const CATALOG = join(ROOT, 'apps/web/src/onboarding/tourCatalog.ts')
const OUT_DIR = join(ROOT, 'apps/landing/src/generated')
const DEV_DOCS = join(ROOT, 'apps/landing/src/content/docs/dev')
const GITHUB = 'https://github.com/pauloedspinho20/OpenAxe'
const BRANCH = 'dev'

/** Repo docs copied to /docs/dev/<slug>, in no particular order (the sidebar orders them). */
export const SYNCED_DOCS = [
  {
    source: 'AGENTS.md',
    slug: 'repo-map',
    title: 'Repo map and commands',
    description:
      'The package map, every verification command, the drift guards and the environment variables, from AGENTS.md.',
  },
  {
    source: 'ARCHITECTURE.md',
    slug: 'architecture',
    title: 'Architecture',
    description:
      'One C++ engine, four front ends: what belongs in packages/core and what a front end may own.',
  },
  {
    source: 'CONTRIBUTING.md',
    slug: 'contributing',
    title: 'Contributing',
    description:
      'Issues, branches, the DCO sign-off, licensing rules and how a change gets merged.',
  },
  {
    source: 'docs/ci-github-actions.md',
    slug: 'ci-and-releases',
    title: 'CI and releases',
    description:
      'The GitHub Actions workflows: the merge gate, native builds, and how a release is cut and published.',
  },
  {
    source: 'docs/known-issues.md',
    slug: 'known-issues',
    title: 'Known issues and workarounds',
    description:
      'Third-party bugs the repo works around, and where each workaround lives. Read before removing one.',
  },
  {
    source: 'packages/core/README.md',
    slug: 'core',
    title: 'The C++ core',
    description:
      'packages/core: the engine, the rig state format, vendored DSP libraries, regression tests and build targets.',
  },
  {
    source: 'apps/desktop/README.md',
    slug: 'desktop',
    title: 'The desktop app',
    description:
      'apps/desktop: the native shell, building and debugging it, packaging, and its bridge to the UI.',
  },
  {
    source: 'packages/vst3/README.md',
    slug: 'plugin',
    title: 'The plugin',
    description:
      'packages/vst3: building the VST3, CLAP and AU plugin, release artifacts, and how it hosts the UI.',
  },
  {
    source: 'apps/web/src/visuals/README.md',
    slug: 'visuals-scenes',
    title: 'Adding a VISUALS scene',
    description: 'How the VISUALS view is laid out, and how to add a scene.',
  },
  {
    source: 'docs/capture-training.md',
    slug: 'capture-training',
    title: 'Capture training internals',
    description:
      'How CAPTURE aligns a recording and trains a .nam model, on WebGPU or the CPU, and what it exports.',
  },
  {
    source: 'docs/synth-guide.md',
    slug: 'synth-internals',
    title: 'Synth internals',
    description: 'The synth block’s signal flow, pitch tracking, MIDI handling and CPU cost.',
  },
  {
    source: 'THIRD_PARTY_NOTICES.md',
    slug: 'licenses',
    title: 'Third-party licenses',
    description:
      'The open-source code OpenAxe compiles in, links or bundles, with each license and where its notice ships.',
  },
]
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

/** Where a repo-relative link should point on the site. */
function rewriteTarget(target, fromDir) {
  if (/^([a-z][a-z0-9+.-]*:|#|\/)/i.test(target)) return target
  const [path, hash] = target.split('#')
  const repoPath = posix.normalize(posix.join(fromDir, path)).replace(/\/$/, '')
  const synced = SYNCED_DOCS.find((doc) => doc.source === repoPath)
  if (synced) return `/docs/dev/${synced.slug}${hash ? `#${hash}` : ''}`
  const abs = join(ROOT, repoPath)
  if (!existsSync(abs)) {
    console.warn(`sync-landing-docs: ${fromDir || '.'}: link to missing ${repoPath}`)
    return `${GITHUB}/blob/${BRANCH}/${repoPath}${hash ? `#${hash}` : ''}`
  }
  const kind = statSync(abs).isDirectory() ? 'tree' : 'blob'
  return `${GITHUB}/${kind}/${BRANCH}/${repoPath}${hash ? `#${hash}` : ''}`
}

/** A synced repo doc as a Starlight page. */
export function devDoc(doc, markdown) {
  const fromDir = posix.dirname(doc.source) === '.' ? '' : posix.dirname(doc.source)
  const lines = markdown.replace(/\r\n/g, '\n').split('\n')
  // Drop the leading `# Title` and the blank lines after it.
  let first = lines.findIndex((line) => line.trim() !== '')
  if (lines[first]?.startsWith('# ')) {
    first++
    while (lines[first]?.trim() === '') first++
  }
  let fence = null
  let heading = ''
  const body = lines.slice(first).flatMap((line) => {
    if (!fence) heading = line.match(/^#{2,6}\s+(.*)/)?.[1] ?? heading
    const open = line.match(/^\s*(`{3,}|~{3,})(\w*)/)
    if (open) {
      if (!fence) {
        fence = open[1]
        // GitHub draws Mermaid diagrams; the site shows their source.
        if (open[2] === 'mermaid') {
          return [
            // Each aside is a labelled region, so the label names the diagram.
            `:::note[Diagram${heading ? `: ${heading.replace(/[[\]`]/g, '')}` : ''}]`,
            `GitHub draws this diagram: [see it there](${GITHUB}/blob/${BRANCH}/${doc.source}). Its source:`,
            ':::',
            '',
            line,
          ]
        }
      } else if (line.trim().startsWith(fence)) fence = null
      return line
    }
    if (fence) return line
    return line.replace(
      /(\]\()([^)\s]+)(\))/g,
      (_, a, target, b) => a + rewriteTarget(target, fromDir) + b,
    )
  })
  const yaml = (value) => JSON.stringify(value)
  return [
    '---',
    `title: ${yaml(doc.title)}`,
    `description: ${yaml(doc.description)}`,
    `editUrl: ${GITHUB}/edit/${BRANCH}/${doc.source}`,
    '---',
    '',
    `<!-- Generated by scripts/sync-landing-docs.mjs from ${doc.source}. Edit that file, not this one. -->`,
    '',
    `:::note[From the repo]`,
    `This page is [${doc.source}](${GITHUB}/blob/${BRANCH}/${doc.source}), copied here on every change.`,
    ':::',
    '',
    ...body,
  ]
    .join('\n')
    .replace(/\n*$/, '\n')
}

const outputs = [
  {
    path: join(OUT_DIR, 'tours.json'),
    content: `${JSON.stringify(readTours(readFileSync(CATALOG, 'utf8')), null, 2)}\n`,
  },
  ...SYNCED_DOCS.map((doc) => ({
    path: join(DEV_DOCS, `${doc.slug}.md`),
    content: devDoc(doc, readFileSync(join(ROOT, doc.source), 'utf8')),
  })),
]

// A synced page whose source was removed from SYNCED_DOCS would linger.
const GENERATED_MARK = '<!-- Generated by scripts/sync-landing-docs.mjs'
const expected = new Set(outputs.map((o) => o.path))
const orphans = existsSync(DEV_DOCS)
  ? readdirSync(DEV_DOCS)
      .map((name) => join(DEV_DOCS, name))
      .filter((path) => !expected.has(path) && readFileSync(path, 'utf8').includes(GENERATED_MARK))
  : []
for (const path of orphans) {
  console.error(`sync-landing-docs: ${relative(ROOT, path)} is no longer synced; delete it`)
}
if (orphans.length > 0) fail('remove the files above')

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
