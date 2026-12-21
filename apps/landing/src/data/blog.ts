/** The blog's posts, as every blog page and the RSS feed read them. */
import { getCollection, type CollectionEntry } from 'astro:content'
import { publishedPosts } from '../lib/blog'

export type Post = CollectionEntry<'blog'>

/** Copy for /blog itself. */
export const BLOG_INDEX = {
  title: 'Blog',
  description:
    'News, guides and behind-the-scenes notes from the people building OpenAxe, the free and open-source guitar and bass rig.',
} as const

/** Published posts, newest first. Drafts appear only on the dev server. */
export async function getPosts(): Promise<Post[]> {
  return publishedPosts(await getCollection('blog'), import.meta.env.DEV)
}
