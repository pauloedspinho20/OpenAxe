import { describe, expect, it } from 'vitest'
import { docsId } from './docs'

describe('docsId', () => {
  it('serves the root index at /docs', () => {
    expect(docsId('index.md')).toBe('docs')
    expect(docsId('index.mdx')).toBe('docs')
  })

  it('prefixes pages and drops nested index files', () => {
    expect(docsId('help.md')).toBe('docs/help')
    expect(docsId('getting-started/index.mdx')).toBe('docs/getting-started')
    expect(docsId('getting-started/first-sound.md')).toBe('docs/getting-started/first-sound')
  })

  it('lower-cases ids so URLs are stable', () => {
    expect(docsId('Help/Report-A-Bug.md')).toBe('docs/help/report-a-bug')
  })
})
