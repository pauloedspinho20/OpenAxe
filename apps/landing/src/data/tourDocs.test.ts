import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import tours from '../generated/tours.json'
import { TOUR_DOCS } from './tourDocs'

const DOCS_DIR = join(import.meta.dirname, '../content/docs')

/** The content file behind a /docs path (src/lib/docs.ts maps files to ids). */
function pageExists(path: string): boolean {
  const rest = path.replace(/^\/docs\/?/, '')
  const candidates = rest === '' ? ['index'] : [rest, `${rest}/index`]
  return candidates.some((name) =>
    ['.md', '.mdx'].some((ext) => existsSync(join(DOCS_DIR, `${name}${ext}`))),
  )
}

describe('help tours → docs pages', () => {
  it('maps every tour in the app to a page', () => {
    const missing = tours.map((tour) => tour.id).filter((id) => !(id in TOUR_DOCS))
    expect(missing, 'add these tours to src/data/tourDocs.ts').toEqual([])
  })

  it('has no entries for tours that no longer exist', () => {
    const ids = new Set(tours.map((tour) => tour.id))
    expect(Object.keys(TOUR_DOCS).filter((id) => !ids.has(id))).toEqual([])
  })

  it.each(Object.entries(TOUR_DOCS))('%s → %s exists', (_id, path) => {
    expect(pageExists(path)).toBe(true)
  })
})
