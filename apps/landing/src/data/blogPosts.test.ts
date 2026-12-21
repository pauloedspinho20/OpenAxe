import { readdirSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { parsePostFile } from '../lib/blog'

const DIR = path.resolve(__dirname, '../content/blog')
const files = readdirSync(DIR).filter((name) => /\.mdx?$/.test(name))

describe('blog post files', () => {
  it.each(files)('%s has the date its file name says', (name) => {
    const { date } = parsePostFile(name)
    const frontmatter = /^---\n([\s\S]*?)\n---/.exec(
      readFileSync(path.join(DIR, name), 'utf8'),
    )?.[1]
    expect(frontmatter?.match(/^date:\s*['"]?(\d{4}-\d{2}-\d{2})/m)?.[1]).toBe(date)
  })

  it('has no two posts with the same slug', () => {
    const slugs = files.map((name) => parsePostFile(name).slug)
    expect(new Set(slugs).size).toBe(slugs.length)
  })
})
