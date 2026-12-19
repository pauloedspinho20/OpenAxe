import { existsSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { EFFECTS } from './effects'
import { STATS } from './stats'

const EFFECT_DOCS = join(import.meta.dirname, '../content/docs/effects')

describe('EFFECTS', () => {
  it('has a summary for every effect the palette offers', () => {
    expect(EFFECTS.filter((e) => !e.summary).map((e) => e.kind)).toEqual([])
  })

  it('agrees with the effect count the site states', () => {
    expect(EFFECTS).toHaveLength(STATS.effects)
  })

  it('has a docs page for every effect', () => {
    const missing = EFFECTS.filter((e) => !existsSync(join(EFFECT_DOCS, `${e.kind}.mdx`))).map(
      (e) => e.kind,
    )
    expect(missing, 'add src/content/docs/effects/<kind>.mdx').toEqual([])
  })

  it('has no docs pages for effects that no longer exist', () => {
    const kinds = new Set<string>(EFFECTS.map((e) => e.kind))
    const pages = readdirSync(EFFECT_DOCS)
      .filter((file) => file.endsWith('.mdx') && file !== 'index.mdx')
      .map((file) => file.replace(/\.mdx$/, ''))
    expect(pages.filter((page) => !kinds.has(page))).toEqual([])
  })
})
