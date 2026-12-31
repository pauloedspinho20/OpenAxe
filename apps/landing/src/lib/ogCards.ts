/**
 * Which sharing card each page gets. Every page has one, found by its path:
 * features, docs and posts from their content, the rest from the list below.
 * Seo.astro and starlight/routeData.ts look a page up here, and
 * pages/og/[...slug].png.ts draws every card listed.
 */
import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import path from 'node:path'
import sharp from 'sharp'
import { getCollection, type CollectionEntry } from 'astro:content'
import { TRIO } from '../../scripts/device-frames.mjs'
import { BLOG_INDEX, getPosts } from '../data/blog'
import { FEATURES_INDEX } from '../data/features'
import { DEFAULT_OG_IMAGE } from '../data/site'
import { guideOf } from './docs'
import { LANDING_DIR, type OgCard, type OgPicture } from './og'

const SHOTS = path.join(LANDING_DIR, 'src/assets/screenshots')
const screen = (name: string) => path.join(LANDING_DIR, 'src/assets/devices', `${name}.webp`)

/** A laptop with the phone standing in front of it. */
const MAC_AND_PHONE: OgPicture = {
  canvas: { width: 1500, height: 1200 },
  items: [
    { frame: 'mac', screen: screen('mac-rig'), left: 0, top: 120, width: 1400 },
    { frame: 'iphone', screen: screen('iphone-rig'), left: 1090, top: 270, width: 400 },
  ],
}
const TRIO_PICTURE: OgPicture = {
  canvas: TRIO.canvas,
  items: (
    [
      ['mac', 'mac-rig'],
      ['ipad', 'ipad-tabs'],
      ['iphone', 'iphone-rig'],
    ] as const
  ).map(([frame, name]) => ({ frame, screen: screen(name), ...TRIO.places[frame] })),
}
const shot = (name: string): OgPicture => ({ file: path.join(SHOTS, `${name}.webp`) })

/** Cards of the pages that aren't in a content collection, by path. */
const PAGES: Record<string, OgCard> = {
  '': {
    kicker: 'Free guitar and bass rig',
    title: 'Free your chains',
    description: 'NAM amps, cabs, effects, a synth and a looper. In your browser, desktop or DAW.',
    picture: TRIO_PICTURE,
  },
  // The web app's own card: apps/web/index.html names it.
  app: {
    kicker: 'Web app',
    title: 'Play in your browser',
    description: 'Plug in and play. No account, nothing to install.',
    picture: MAC_AND_PHONE,
  },
  download: {
    kicker: 'Download',
    title: 'Desktop app, plugin and Android',
    description: 'For macOS, Windows, Linux and Android. VST3, CLAP and AU.',
    picture: shot('device-mac-rig'),
  },
  features: {
    kicker: 'Features',
    title: FEATURES_INDEX.title,
    description: FEATURES_INDEX.description,
    picture: MAC_AND_PHONE,
  },
  blog: { kicker: 'Blog', title: 'News and guides', description: BLOG_INDEX.description },
  changelog: {
    kicker: 'Changelog',
    title: 'What changed in every release',
    description: 'New features, fixes and other changes, newest first.',
  },
  roadmap: {
    kicker: 'Roadmap',
    title: "What we're building next",
    description: "Straight from the project's GitHub epics.",
  },
  community: {
    kicker: 'Community',
    title: 'Built in the open',
    description: 'Ask questions, report bugs and send your first change.',
  },
  compatibility: {
    kicker: 'Compatibility',
    title: 'Will it run here?',
    description: 'Check your browser, computer and DAW.',
  },
  support: {
    kicker: 'Support',
    title: 'Support OpenAxe',
    description: 'Free, with no paid version. A tip keeps it going.',
  },
  press: {
    kicker: 'Press kit',
    title: 'Writing about OpenAxe?',
    description: 'Logos, colours, screenshots and device pictures.',
    picture: shot('device-trio'),
  },
  404: {
    kicker: 'Page not found',
    title: 'No signal here',
    description: 'This page moved or never existed.',
  },
  accessibility: {
    kicker: 'Accessibility',
    title: 'How accessible is OpenAxe?',
    description: "What works, what doesn't yet, and how to tell us.",
  },
}

/** An image named in an entry's frontmatter, resolved from its Markdown file. */
async function frontmatterImage(
  entry: CollectionEntry<'features'> | CollectionEntry<'blog'>,
  field: string,
): Promise<OgPicture | undefined> {
  if (!entry.filePath) return undefined
  const file = path.join(LANDING_DIR, entry.filePath)
  const match = new RegExp(`^${field}:\\s*['"]?(.+?)['"]?\\s*$`, 'm').exec(
    await readFile(file, 'utf8'),
  )
  return match ? { file: path.resolve(path.dirname(file), match[1]) } : undefined
}

/** The first screenshot on a docs page that isn't a thin strip of the app. */
async function firstImage(entry: CollectionEntry<'docs'>): Promise<OgPicture | undefined> {
  const folder = path.resolve(LANDING_DIR, path.dirname(entry.filePath ?? ''))
  for (const match of (entry.body ?? '').matchAll(
    /!\[[^\]]*\]\((\.[^)\s]+\.(?:webp|png|jpe?g))/g,
  )) {
    const file = path.resolve(folder, match[1])
    const { width, height } = await sharp(file).metadata()
    if (width / height < 3 && height / width < 3) return { file }
  }
  return undefined
}

let cards: Promise<Map<string, OgCard>> | undefined

/** Every card, by page path without its leading slash ('' is the home page). */
export function getOgCards(): Promise<Map<string, OgCard>> {
  // The dev server keeps this module alive while content changes.
  if (!cards || import.meta.env.DEV) cards = buildCards()
  return cards
}

async function buildCards() {
  const all = new Map(Object.entries(PAGES))
  for (const entry of await getCollection('features'))
    all.set(`features/${entry.id}`, {
      kicker: entry.data.name,
      title: entry.data.title,
      description: entry.data.description,
      picture:
        (await frontmatterImage(entry, 'mockup')) ?? (await frontmatterImage(entry, 'screenshot')),
    })
  for (const post of await getPosts())
    all.set(`blog/${post.id}`, {
      kicker: 'Blog',
      title: post.data.title,
      description: post.data.description,
      picture: post.data.cover ? await frontmatterImage(post, 'cover') : undefined,
    })
  for (const entry of await getCollection('docs'))
    all.set(entry.id, {
      kicker: guideOf(entry.id) === 'dev' ? 'Developer guide' : 'User guide',
      title: entry.data.title,
      description: entry.data.description,
      picture: await firstImage(entry),
    })
  return all
}

/** Files that decide how every card looks: changing one changes every address. */
const DESIGN_FILES = [
  'src/lib/og.ts',
  'scripts/device-frames.mjs',
  'public/logo.svg',
  '../../brand/openaxe-lockup-on-dark.svg',
].map((file) => path.join(LANDING_DIR, file))

const fileHashes = new Map<string, Promise<string>>()
function fileHash(file: string) {
  let hash = fileHashes.get(file)
  if (!hash || import.meta.env.DEV) {
    hash = readFile(file).then((data) => createHash('sha256').update(data).digest('hex'))
    fileHashes.set(file, hash)
  }
  return hash
}

const pictureFiles = (picture?: OgPicture) =>
  !picture ? [] : 'file' in picture ? [picture.file] : picture.items.map((item) => item.screen)

/** The card a page uses: tag and numbered blog pages share the blog's. */
function cardSlug(pagePath: string) {
  const slug = pagePath.replace(/^\/+|\/+$/g, '').replace(/\.html$/, '')
  return /^blog\/(?:tags\/.+|\d+)$/.test(slug) ? 'blog' : slug
}

/**
 * The address and description of a page's sharing image. Chat apps keep a copy
 * by address, so it carries a hash of everything drawn on the card.
 */
export async function ogImageFor(pagePath: string): Promise<{ image: string; alt: string }> {
  const slug = cardSlug(pagePath)
  const card = (await getOgCards()).get(slug)
  if (!card) throw new Error(`/${slug} has no sharing card: add one to PAGES in src/lib/ogCards.ts`)
  // Paths relative to the package, so two machines agree on the hash.
  const content = JSON.stringify(card, (_, value: unknown) =>
    typeof value === 'string' && value.startsWith(LANDING_DIR)
      ? path.relative(LANDING_DIR, value).split(path.sep).join('/')
      : value,
  )
  const files = await Promise.all(
    [...DESIGN_FILES, ...pictureFiles(card.picture)].map((file) =>
      fileHash(file).catch(() => {
        throw new Error(`The sharing card of /${slug} needs ${file}, which can't be read`)
      }),
    ),
  )
  const hash = createHash('sha256').update(content).update(files.join()).digest('hex').slice(0, 8)
  const file = slug === '' ? DEFAULT_OG_IMAGE : `/og/${slug}.png`
  return { image: `${file}?v=${hash}`, alt: `${card.title}: ${card.kicker} · OpenAxe` }
}
