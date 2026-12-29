#!/usr/bin/env node
// Checks what the built pages tell search engines and link previews (issue #770):
// a title, description, canonical and sharing image on every page, and one
// address per page that the canonical, og:url and sitemap all agree on.
//
// It reads the build output, because the docs' tags come from Starlight and
// only exist there. Run it after `pnpm build`.
//
// Usage:
//   node scripts/check-page-meta.mjs           # the landing site and the web app
//   node scripts/check-page-meta.mjs landing   # apps/landing/dist
//   node scripts/check-page-meta.mjs web       # apps/web/dist
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { dirname, join, relative, sep } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)))
const LANDING_DIST = join(ROOT, 'apps/landing/dist')
const WEB_DIST = join(ROOT, 'apps/web/dist')
const WEB_URL = 'https://openaxe.pages.dev/'
const WEB_IMAGE = 'https://openaxe-site.pages.dev/og/app.png'

// Our own limits: search engines cut by width and publish no fixed number.
const MAX_TITLE = 60
const MAX_DESCRIPTION = 160
const MAX_IMAGE_BYTES = 300 * 1024
/** Pages that may share the blog's card: its later pages and its tags. */
const SHARES_CARD = /^blog(?:\.html|\/(?:\d+|tags\/.+)\.html)$/

const TARGETS = ['landing', 'web']
const targets = process.argv.length > 2 ? process.argv.slice(2) : TARGETS
const unknown = targets.filter((target) => !TARGETS.includes(target))
if (unknown.length > 0) {
  console.error(`check-page-meta: unknown target ${unknown.join(', ')} (use landing or web)`)
  process.exit(1)
}

const problems = []

const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" }
const decode = (text) =>
  text.replace(/&(?:#x([\da-f]+)|#(\d+)|(\w+));/gi, (whole, hex, dec, name) => {
    if (hex) return String.fromCodePoint(parseInt(hex, 16))
    if (dec) return String.fromCodePoint(Number(dec))
    return ENTITIES[name] ?? whole
  })

/** The <head>'s title, canonical links and named meta tags (every value of each). */
function readHead(html) {
  const head = (/<head[^>]*>([\s\S]*?)<\/head>/i.exec(html)?.[1] ?? '').replace(
    /<!--[\s\S]*?-->/g,
    '',
  )
  const meta = new Map()
  const canonicals = []
  for (const [, tag, body] of head.matchAll(/<(meta|link)\b((?:"[^"]*"|'[^']*'|[^>"'])*)>/gi)) {
    const attrs = {}
    for (const [, key, double, single] of body.matchAll(/([\w:-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g))
      attrs[key.toLowerCase()] = decode(double ?? single)
    if (tag.toLowerCase() === 'link') {
      if (attrs.rel === 'canonical') canonicals.push(attrs.href)
      continue
    }
    const key = attrs.property ?? attrs.name
    if (key) meta.set(key, [...(meta.get(key) ?? []), attrs.content ?? ''])
  }
  const titles = [...head.matchAll(/<title[^>]*>([\s\S]*?)<\/title>/gi)].map((m) => decode(m[1]))
  return { titles, canonicals, meta }
}

/** Checks a sharing image's file: a 1200x630 PNG that chat apps will load. */
function checkImage(label, file) {
  if (!existsSync(file)) return problems.push(`${label}: ${relative(ROOT, file)} was not built`)
  const { size } = statSync(file)
  if (size > MAX_IMAGE_BYTES)
    problems.push(`${label}: its image is ${Math.round(size / 1024)} KB, over 300 KB`)
  const png = readFileSync(file)
  const isPng = png.subarray(1, 4).toString('latin1') === 'PNG'
  if (!isPng || png.readUInt32BE(16) !== 1200 || png.readUInt32BE(20) !== 630)
    problems.push(`${label}: its image is not a 1200x630 PNG`)
}

/** Checks one page and returns its title, description and canonical. */
function checkPage(label, html) {
  const { titles, canonicals, meta } = readHead(html)
  const fail = (message) => problems.push(`${label}: ${message}`)

  const single = (name, values) => {
    if (values.length !== 1 || !values[0]?.trim())
      fail(`needs exactly one ${name}, has ${values.filter((v) => v?.trim()).length}`)
    return values[0]?.trim() ?? ''
  }
  const only = (key) => single(key, meta.get(key) ?? [])

  const title = single('<title>', titles)
  const description = only('description')
  const canonical = single('canonical', canonicals)
  if (title.length > MAX_TITLE)
    fail(`title is ${title.length} characters, over ${MAX_TITLE}: "${title}"`)
  if (description.length > MAX_DESCRIPTION)
    fail(`description is ${description.length} characters, over ${MAX_DESCRIPTION}`)

  if (!canonical.startsWith('https://')) fail(`canonical is not an https address: "${canonical}"`)
  if (/\.html$/.test(canonical)) fail(`canonical ends in .html, which redirects: ${canonical}`)
  const ogUrl = only('og:url')
  if (ogUrl !== canonical) fail(`og:url (${ogUrl}) differs from the canonical (${canonical})`)

  for (const key of [
    'og:title',
    'og:description',
    'og:type',
    'og:image:alt',
    'twitter:card',
    'twitter:image:alt',
  ])
    only(key)
  for (const key of ['og:image', 'twitter:image']) {
    const image = only(key)
    if (image && !image.startsWith('https://')) fail(`${key} is not an https address: "${image}"`)
  }
  if (only('og:image:width') !== '1200' || only('og:image:height') !== '630')
    fail('og:image:width and og:image:height must be 1200 and 630')

  return { label, title, description, canonical, image: meta.get('og:image')?.[0] ?? '' }
}

function requireBuild(dir, command) {
  if (existsSync(join(dir, 'index.html'))) return true
  console.error(`check-page-meta: ${relative(ROOT, dir)} is not built. Run \`${command}\` first.`)
  process.exit(1)
}

function checkLanding() {
  requireBuild(LANDING_DIST, 'pnpm --filter @openaxe/landing build')
  const files = readdirSync(LANDING_DIST, { recursive: true, encoding: 'utf8' })
    .map((file) => file.split(sep).join('/'))
    .filter((file) => file.endsWith('.html'))
    .sort()
  const pages = files.map((file) => ({
    file,
    ...checkPage(`landing/${file}`, readFileSync(join(LANDING_DIST, file), 'utf8')),
  }))

  for (const field of ['title', 'description', 'canonical']) {
    const seen = new Map()
    for (const page of pages) {
      if (!page[field]) continue
      const first = seen.get(page[field])
      if (first) problems.push(`${page.label}: same ${field} as ${first}: "${page[field]}"`)
      else seen.set(page[field], page.label)
    }
  }

  // The address each file is served at, and that the sitemap lists.
  const sitemap = readdirSync(LANDING_DIST)
    .filter((file) => /^sitemap-\d+\.xml$/.test(file))
    .flatMap((file) =>
      [...readFileSync(join(LANDING_DIST, file), 'utf8').matchAll(/<loc>([^<]*)<\/loc>/g)].map(
        (m) => decode(m[1]),
      ),
    )
  const listed = new Set(sitemap)
  const images = new Map()
  const origin = sitemap[0] ? new URL(sitemap[0]).origin : ''
  if (!origin) problems.push('landing: the sitemap lists no pages')
  for (const page of pages) {
    const served = `${origin}/${page.file.replace(/(^|\/)index\.html$/, '').replace(/\.html$/, '')}`
    if (page.canonical !== served)
      problems.push(`${page.label}: canonical is ${page.canonical}, but it is served at ${served}`)
    // The error page has no address of its own, so it stays out of the sitemap.
    if (page.file !== '404.html' && !listed.has(page.canonical))
      problems.push(`${page.label}: ${page.canonical} is not in the sitemap`)
    if (page.image.startsWith(`${origin}/`)) {
      const first = images.get(page.image)
      if (!first) {
        images.set(page.image, page)
        checkImage(page.label, join(LANDING_DIST, new URL(page.image).pathname))
      } else if (!SHARES_CARD.test(page.file) || !SHARES_CARD.test(first.file))
        problems.push(`${page.label}: has the same sharing image as ${first.label}`)
    }
  }
  // The web app's own image, which its index.html names.
  checkImage('landing: the web app', join(LANDING_DIST, 'og/app.png'))
  return pages.length
}

function checkWeb() {
  requireBuild(WEB_DIST, 'pnpm build:web')
  const page = checkPage('web/index.html', readFileSync(join(WEB_DIST, 'index.html'), 'utf8'))
  if (page.canonical !== WEB_URL)
    problems.push(`${page.label}: canonical is ${page.canonical}, expected ${WEB_URL}`)
  // The landing build draws it and checks it (checkLanding).
  if (page.image !== WEB_IMAGE)
    problems.push(`${page.label}: og:image is ${page.image}, expected ${WEB_IMAGE}`)
  // Without the file, the host answers /robots.txt with the app's HTML.
  const robots = join(WEB_DIST, 'robots.txt')
  if (!existsSync(robots) || !/^User-agent:/m.test(readFileSync(robots, 'utf8')))
    problems.push('web: robots.txt is missing or has no User-agent line')
  return 1
}

const RUN = { landing: checkLanding, web: checkWeb }
const checked = targets.reduce((total, target) => total + RUN[target](), 0)

if (problems.length > 0) {
  console.error(`check-page-meta: ${problems.length} problem(s)\n`)
  for (const problem of problems) console.error(`  ${problem}`)
  process.exit(1)
}
console.log(`check-page-meta: OK (${checked} page(s): ${targets.join(', ')})`)
