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

export const collections = { faq }
