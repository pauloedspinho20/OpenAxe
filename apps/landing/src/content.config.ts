import { docsLoader } from '@astrojs/starlight/loaders'
import { docsSchema } from '@astrojs/starlight/schema'
import { glob } from 'astro/loaders'
import { parsePostFile } from './lib/blog'
import { docsId } from './lib/docs'
import { defineCollection, z } from 'astro:content'

/** The user guide, served by Starlight at /docs (ids from lib/docs.ts). */
const docs = defineCollection({
  loader: docsLoader({ generateId: ({ entry }) => docsId(entry) }),
  schema: docsSchema(),
})

/**
 * Home-page FAQ. One Markdown file per question; the page and its FAQPage
 * JSON-LD are both built from these, so the two can't drift.
 */
const faq = defineCollection({
  loader: glob({ pattern: '*.md', base: './src/content/faq' }),
  schema: z.object({
    question: z.string(),
    /** Position on the page, ascending. */
    order: z.number().int(),
  }),
})

/** The app's top-level view ids (apps/web/src/appViews.ts). */
const VIEW_IDS = ['rig', 'theory', 'tabs', 'player', 'visuals', 'capture'] as const

/**
 * One page per feature under /features. Each targets one plain search in its
 * `title` (the H1); `name` is the short label used in lists and breadcrumbs.
 */
const features = defineCollection({
  loader: glob({ pattern: '*.md', base: './src/content/features' }),
  schema: ({ image }) =>
    z.object({
      name: z.string(),
      title: z.string(),
      /** Meta description and lead paragraph: one or two sentences. */
      description: z.string().max(170),
      /** The app view this feature lives in; "Open in the app" lands there. */
      view: z.enum(VIEW_IDS),
      order: z.number().int(),
      screenshot: image(),
      screenshotAlt: z.string(),
      /** Optional demo video under /media/ shown instead of the static screenshot. */
      video: z.string().optional(),
      /** The "what you can do" blocks: three to six. */
      highlights: z
        .array(z.object({ title: z.string(), text: z.string() }))
        .min(3)
        .max(6),
      /** Where it runs, when that isn't everywhere. */
      availability: z.string().optional(),
      /** Slugs of other feature pages to suggest at the end. */
      related: z.array(z.string()).default([]),
      /** Guides in /docs that go with this feature ("Learn how"). */
      docs: z.array(z.object({ label: z.string(), href: z.string() })).default([]),
    }),
})

/**
 * Blog posts: `src/content/blog/YYYY-MM-DD-slug.md(x)`, served at
 * /blog/<slug>. The schema is strict, so a misspelt field fails the build.
 */
const blog = defineCollection({
  loader: glob({
    pattern: '*.{md,mdx}',
    base: './src/content/blog',
    generateId: ({ entry }) => parsePostFile(entry).slug,
  }),
  schema: ({ image }) =>
    z
      .object({
        title: z.string().max(90),
        /** Meta description, link previews and the post's lead. */
        description: z.string().max(160),
        /** Must match the date in the file name. */
        date: z.coerce.date(),
        updated: z.coerce.date().optional(),
        /** Lowercase, hyphenated: each is a page at /blog/tags/<tag>. */
        tags: z
          .array(z.string().regex(/^[a-z0-9]+(-[a-z0-9]+)*$/, 'Tags are lowercase-with-hyphens'))
          .max(5)
          .default([]),
        /** Shown at the top of the post and on its link preview. */
        cover: image().optional(),
        coverAlt: z.string().optional(),
        /** Drafts show on the dev server only. */
        draft: z.boolean().default(false),
        /** A GitHub Discussions thread: the post links to it as "Discuss on GitHub". */
        discussion: z
          .string()
          .regex(
            /^https:\/\/github\.com\/[^/]+\/[^/]+\/discussions\/\d+$/,
            'A GitHub Discussions URL',
          )
          .optional(),
      })
      .strict()
      .refine((post) => !post.cover || post.coverAlt, {
        message: 'A cover needs coverAlt',
        path: ['coverAlt'],
      }),
})

/**
 * Use-case pages under /for (bass, home recording, live): who it's for, what
 * they'd use, and links into the docs and feature pages. Every claim must be
 * backed by a feature page or a doc; counts come from data/stats.ts.
 */
const useCases = defineCollection({
  loader: glob({ pattern: '*.md', base: './src/content/for' }),
  schema: ({ image }) =>
    z.object({
      /** Short label for lists and breadcrumbs, e.g. "Bass". */
      name: z.string(),
      /** The H1. */
      title: z.string(),
      /** Meta description and lead paragraph. */
      description: z.string().max(170),
      order: z.number().int(),
      /** Three to five sections, each with a screenshot. */
      sections: z
        .array(
          z.object({
            title: z.string(),
            text: z.string(),
            screenshot: image(),
            screenshotAlt: z.string(),
            /** Optional demo video under /media/ shown instead of the static screenshot. */
            video: z.string().optional(),
            /** The frame's strip label, e.g. "RIG". */
            frame: z.string(),
            /** Optional "learn more" link under the text. */
            link: z.object({ label: z.string(), href: z.string() }).optional(),
          }),
        )
        .min(3)
        .max(5),
      /** "What you need" list. */
      needs: z.array(z.string()).min(1),
      /** Guides in /docs (each must exist). */
      docs: z.array(z.object({ label: z.string(), href: z.string() })).min(1),
      /** Slugs of feature pages to suggest. */
      features: z.array(z.string()).default([]),
    }),
})

export const collections = { blog, docs, faq, features, useCases }
