/**
 * Link-preview images: /og/<page path>.png, one per page that sets
 * `image={ogImagePath(...)}`. Rendered once at build (see lib/og.ts).
 */
import { readFile } from 'node:fs/promises'
import path from 'node:path'
import type { APIRoute, GetStaticPaths } from 'astro'
import { getCollection, type CollectionEntry } from 'astro:content'
import { LANDING_DIR, renderOgImage, type OgCard } from '../../lib/og'
import { BLOG_INDEX, getPosts } from '../../data/blog'
import { FEATURES_INDEX } from '../../data/features'

/**
 * An image on disk named in an entry's frontmatter (a feature's `screenshot`,
 * a post's `cover`): the path as written, resolved from the Markdown file.
 */
async function frontmatterImage(
  entry: CollectionEntry<'features'> | CollectionEntry<'blog'>,
  field: string,
) {
  if (!entry.filePath) return undefined
  const file = path.join(LANDING_DIR, entry.filePath)
  const match = new RegExp(`^${field}:\\s*['"]?(.+?)['"]?\\s*$`, 'm').exec(
    await readFile(file, 'utf8'),
  )
  return match ? path.resolve(path.dirname(file), match[1]) : undefined
}

export const getStaticPaths = (async () => {
  const features = await getCollection('features')
  const cards: Array<{ slug: string; card: OgCard }> = [
    {
      slug: 'features',
      card: {
        kicker: 'Features',
        title: FEATURES_INDEX.title,
        description: FEATURES_INDEX.description,
      },
    },
  ]
  for (const entry of features) {
    cards.push({
      slug: `features/${entry.id}`,
      card: {
        kicker: entry.data.name,
        title: entry.data.title,
        description: entry.data.description,
        screenshot: await frontmatterImage(entry, 'screenshot'),
      },
    })
  }
  cards.push({
    slug: 'blog',
    card: { kicker: 'Blog', title: 'News and guides', description: BLOG_INDEX.description },
  })
  for (const post of await getPosts()) {
    cards.push({
      slug: `blog/${post.id}`,
      card: {
        kicker: 'Blog',
        title: post.data.title,
        description: post.data.description,
        screenshot: post.data.cover ? await frontmatterImage(post, 'cover') : undefined,
      },
    })
  }
  return cards.map(({ slug, card }) => ({ params: { slug }, props: { card } }))
}) satisfies GetStaticPaths

export const GET: APIRoute = async ({ props }) => {
  const png = await renderOgImage((props as { card: OgCard }).card)
  return new Response(new Uint8Array(png), { headers: { 'content-type': 'image/png' } })
}
