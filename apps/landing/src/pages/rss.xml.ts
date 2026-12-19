/** /rss.xml: RSS 2.0 feed of every published post, newest first. */
import type { APIRoute } from 'astro'
import { BLOG_INDEX, getPosts } from '../data/blog'
import { postPath } from '../lib/blog'

const escapeXml = (text: string): string =>
  text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;')

export const GET: APIRoute = async ({ site }) => {
  const posts = await getPosts()
  const url = (path: string) => new URL(path, site).href
  const items = posts.map((post) => {
    const link = url(postPath(post.id))
    return [
      '    <item>',
      `      <title>${escapeXml(post.data.title)}</title>`,
      `      <link>${link}</link>`,
      `      <guid isPermaLink="true">${link}</guid>`,
      `      <description>${escapeXml(post.data.description)}</description>`,
      `      <pubDate>${post.data.date.toUTCString()}</pubDate>`,
      ...post.data.tags.map((tag) => `      <category>${escapeXml(tag)}</category>`),
      '    </item>',
    ].join('\n')
  })
  const latest = posts[0]?.data.date ?? new Date(0)
  const xml = [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<rss version="2.0" xmlns:atom="http://www.w3.org/2005/Atom">',
    '  <channel>',
    '    <title>OpenAxe Blog</title>',
    `    <link>${url('/blog')}</link>`,
    `    <description>${escapeXml(BLOG_INDEX.description)}</description>`,
    '    <language>en</language>',
    `    <lastBuildDate>${latest.toUTCString()}</lastBuildDate>`,
    `    <atom:link href="${url('/rss.xml')}" rel="self" type="application/rss+xml" />`,
    ...items,
    '  </channel>',
    '</rss>',
    '',
  ].join('\n')
  return new Response(xml, { headers: { 'content-type': 'application/rss+xml; charset=utf-8' } })
}
