import { describe, expect, it } from 'vitest'
import {
  formatDate,
  isoDay,
  parsePostFile,
  publishedPosts,
  readingMinutes,
  tagCounts,
} from './blog'

describe('parsePostFile', () => {
  it('reads the date and slug', () => {
    expect(parsePostFile('2026-12-19-meet-openaxe.md')).toEqual({
      date: '2026-12-19',
      slug: 'meet-openaxe',
    })
    expect(parsePostFile('2026-01-02-a2.mdx').slug).toBe('a2')
  })

  it('rejects other names', () => {
    for (const name of [
      'meet-openaxe.md',
      '2026-12-19-Meet.md',
      '2026-12-19_meet.md',
      '2026-12-19-meet.txt',
    ]) {
      expect(() => parsePostFile(name)).toThrow(/YYYY-MM-DD-slug/)
    }
  })
})

describe('readingMinutes', () => {
  it('counts prose, not code or imports', () => {
    const prose = Array.from({ length: 440 }, () => 'word').join(' ')
    const code = '```js\n' + Array.from({ length: 2000 }, () => 'x').join(' ') + '\n```'
    expect(readingMinutes(`import A from './a'\n\n${prose}\n\n${code}`)).toBe(2)
  })

  it('is at least a minute', () => {
    expect(readingMinutes('Short.')).toBe(1)
  })
})

describe('dates', () => {
  it('formats calendar days in UTC', () => {
    const date = new Date('2026-12-19')
    expect(formatDate(date)).toBe('19 December 2026')
    expect(isoDay(date)).toBe('2026-12-19')
  })
})

const post = (date: string, draft = false, tags: string[] = []) => ({
  data: { date: new Date(date), draft, tags },
})

describe('publishedPosts', () => {
  it('sorts newest first and leaves drafts out of production', () => {
    const posts = [post('2026-01-01'), post('2026-03-01', true), post('2026-02-01')]
    expect(publishedPosts(posts, false).map((p) => isoDay(p.data.date))).toEqual([
      '2026-02-01',
      '2026-01-01',
    ])
    expect(publishedPosts(posts, true)).toHaveLength(3)
  })
})

describe('tagCounts', () => {
  it('orders by use, then name', () => {
    const posts = [post('2026-01-01', false, ['b', 'a']), post('2026-01-02', false, ['b', 'c'])]
    expect(tagCounts(posts)).toEqual([
      { tag: 'b', count: 2 },
      { tag: 'a', count: 1 },
      { tag: 'c', count: 1 },
    ])
  })
})
