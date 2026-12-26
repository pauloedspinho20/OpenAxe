/**
 * Blog helpers that don't need Astro, so they can be unit-tested. Posts live
 * in src/content/blog as `YYYY-MM-DD-slug.md(x)`; the slug is the URL.
 */

export const POSTS_PER_PAGE = 10

const FILE_NAME = /^(\d{4}-\d{2}-\d{2})-([a-z0-9]+(?:-[a-z0-9]+)*)\.mdx?$/

/** Date and slug from a post's file name. Throws on any other name, which fails the build. */
export function parsePostFile(fileName: string): { date: string; slug: string } {
  const match = FILE_NAME.exec(fileName)
  if (!match) {
    throw new Error(
      `Blog post "${fileName}" must be named YYYY-MM-DD-slug.md or .mdx, in lowercase with hyphens.`,
    )
  }
  return { date: match[1], slug: match[2] }
}

export const postPath = (slug: string): string => `/blog/${slug}`
export const tagPath = (tag: string): string => `/blog/tags/${tag}`

/** Minutes to read, at 220 words a minute, leaving out code blocks and imports. */
export function readingMinutes(markdown: string): number {
  const prose = markdown
    .replace(/^```[\s\S]*?^```/gm, ' ')
    .replace(/^(import|export) .*$/gm, ' ')
    .replace(/<[^>]+>/g, ' ')
  const words = prose.split(/\s+/).filter((word) => /\w/.test(word)).length
  return Math.max(1, Math.round(words / 220))
}

const DATE_FORMAT = new Intl.DateTimeFormat('en-GB', {
  day: 'numeric',
  month: 'long',
  year: 'numeric',
  timeZone: 'UTC',
})

/** "19 December 2026". Dates are calendar days, so they're read and shown in UTC. */
export const formatDate = (date: Date): string => DATE_FORMAT.format(date)

/** `2026-12-19`, for `<time datetime>` and the file name check. */
export const isoDay = (date: Date): string => date.toISOString().slice(0, 10)

interface Dated {
  data: { date: Date; draft: boolean }
}

/** Newest first; drafts only when `includeDrafts` (dev server, never a production build). */
export function publishedPosts<T extends Dated>(posts: readonly T[], includeDrafts: boolean): T[] {
  return posts
    .filter((post) => includeDrafts || !post.data.draft)
    .sort((a, b) => b.data.date.getTime() - a.data.date.getTime())
}

/** Every tag with how many posts use it, most used first, then A to Z. */
export function tagCounts(posts: readonly { data: { tags: readonly string[] } }[]) {
  const counts = new Map<string, number>()
  for (const post of posts) {
    for (const tag of post.data.tags) counts.set(tag, (counts.get(tag) ?? 0) + 1)
  }
  return [...counts]
    .map(([tag, count]) => ({ tag, count }))
    .sort((a, b) => b.count - a.count || a.tag.localeCompare(b.tag))
}
