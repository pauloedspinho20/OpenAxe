import { glob } from 'astro/loaders'
import { defineCollection, z } from 'astro:content'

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
      /** The "what you can do" blocks: three to six. */
      highlights: z
        .array(z.object({ title: z.string(), text: z.string() }))
        .min(3)
        .max(6),
      /** Where it runs, when that isn't everywhere. */
      availability: z.string().optional(),
      /** Slugs of other feature pages to suggest at the end. */
      related: z.array(z.string()).default([]),
      /** Guides in /docs (phase 4); none yet. */
      docs: z.array(z.object({ label: z.string(), href: z.string() })).default([]),
    }),
})

export const collections = { faq, features }
