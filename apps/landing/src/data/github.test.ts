import { describe, expect, it } from 'vitest'

import {
  buildSnapshot,
  cleanEpicTitle,
  groupRoadmap,
  parseChecklist,
  parseContributors,
  parseEpics,
  parseRepoStats,
  percent,
  type Epic,
} from '../lib/github'
import { CONTRIBUTORS, GITHUB_STATS, ROADMAP } from './github'

const user = (login: string, contributions: number, type = 'User') => ({
  login,
  avatar_url: `https://avatars.example/${login}`,
  html_url: `https://github.com/${login}`,
  contributions,
  type,
})

describe('parseContributors', () => {
  it('drops bots and sorts by contributions', () => {
    const list = parseContributors([
      user('alice', 3),
      user('github-actions[bot]', 57, 'Bot'),
      user('dependabot[bot]', 17, 'Bot'),
      user('renovate[bot]', 9),
      user('bob', 40),
    ])
    expect(list.map((c) => c.login)).toEqual(['bob', 'alice'])
    expect(list[0]).toEqual({
      login: 'bob',
      avatarUrl: 'https://avatars.example/bob',
      url: 'https://github.com/bob',
      contributions: 40,
    })
  })

  it('returns nothing for a non-list (an API error body)', () => {
    expect(parseContributors({ message: 'API rate limit exceeded' })).toEqual([])
  })
})

describe('parseRepoStats', () => {
  it('reads the counts and counts humans only', () => {
    const stats = parseRepoStats(
      { stargazers_count: 12, forks_count: 2, open_issues_count: 30 },
      parseContributors([user('a', 1), user('b[bot]', 5, 'Bot')]),
    )
    expect(stats).toEqual({ stars: 12, forks: 2, openIssues: 30, contributors: 1 })
  })

  it('defaults missing values to zero', () => {
    expect(parseRepoStats(null, [])).toEqual({ stars: 0, forks: 0, openIssues: 0, contributors: 0 })
  })
})

describe('parseChecklist', () => {
  it('counts checked and open task-list items', () => {
    const body = [
      '## Phases',
      '- [x] one',
      '- [X] two',
      '  - [ ] nested',
      '* [ ] star bullet',
      '1. [x] numbered',
      '- [ ]',
      '- not a task',
      '[x] no bullet',
    ].join('\n')
    expect(parseChecklist(body)).toEqual({ done: 3, total: 6 })
  })

  it('ignores task lists inside code fences', () => {
    expect(parseChecklist('```md\n- [x] example\n```\n- [ ] real')).toEqual({ done: 0, total: 1 })
  })

  it('handles an empty body', () => {
    expect(parseChecklist(null)).toEqual({ done: 0, total: 0 })
  })
})

describe('cleanEpicTitle', () => {
  it.each([
    ['epic: landing overhaul', 'Landing overhaul'],
    ['epic(media): Media Center & tabs', 'Media Center & tabs'],
    ['[Epic] Tuner', 'Tuner'],
    ['feat: Mono Synth block', 'Mono Synth block'],
    ['songs: song library', 'Songs: song library'],
    ['epic:', 'Epic:'],
  ])('%s → %s', (input, expected) => {
    expect(cleanEpicTitle(input)).toBe(expected)
  })
})

describe('parseEpics', () => {
  it('skips pull requests and reads progress, labels and state', () => {
    const epics = parseEpics([
      {
        number: 10,
        title: 'epic: thing',
        html_url: 'https://github.com/o/r/issues/10',
        state: 'open',
        labels: [{ name: 'epic' }, 'web'],
        body: '- [x] a\n- [ ] b',
        closed_at: null,
      },
      { number: 11, title: 'a PR', pull_request: { url: 'x' }, state: 'open' },
      {
        number: 12,
        title: 'epic: sub-issues',
        html_url: 'u',
        state: 'closed',
        state_reason: 'completed',
        closed_at: '2026-06-01T00:00:00Z',
        body: '',
        sub_issues_summary: { total: 4, completed: 3 },
      },
    ])
    expect(epics).toHaveLength(2)
    expect(epics[0]).toMatchObject({
      number: 10,
      title: 'Thing',
      state: 'open',
      labels: ['epic', 'web'],
      progress: { done: 1, total: 2 },
    })
    expect(epics[1]).toMatchObject({
      state: 'closed',
      stateReason: 'completed',
      progress: { done: 3, total: 4 },
    })
  })
})

const epic = (over: Partial<Epic>): Epic => ({
  number: 1,
  title: 'T',
  url: 'u',
  state: 'open',
  stateReason: null,
  labels: [],
  closedAt: null,
  progress: { done: 0, total: 0 },
  ...over,
})

describe('groupRoadmap', () => {
  const now = new Date('2026-12-19T00:00:00Z')

  it('splits open epics by progress and keeps the last year of shipped ones', () => {
    const groups = groupRoadmap(
      [
        epic({ number: 1, progress: { done: 1, total: 4 } }),
        epic({ number: 2, progress: { done: 3, total: 4 } }),
        epic({ number: 3, progress: { done: 0, total: 5 } }),
        epic({ number: 4 }),
        epic({
          number: 5,
          state: 'closed',
          stateReason: 'completed',
          closedAt: '2026-11-01T00:00:00Z',
        }),
        epic({
          number: 6,
          state: 'closed',
          stateReason: 'completed',
          closedAt: '2026-12-10T00:00:00Z',
        }),
        epic({
          number: 7,
          state: 'closed',
          stateReason: 'completed',
          closedAt: '2025-06-01T00:00:00Z',
        }),
        epic({
          number: 8,
          state: 'closed',
          stateReason: 'not_planned',
          closedAt: '2026-12-01T00:00:00Z',
        }),
      ],
      now,
    )
    expect(groups.inProgress.map((e) => e.number)).toEqual([2, 1])
    expect(groups.planned.map((e) => e.number)).toEqual([4, 3])
    expect(groups.shipped.map((e) => e.number)).toEqual([6, 5])
  })

  it('percent rounds and treats an empty checklist as 0', () => {
    expect(percent({ done: 1, total: 3 })).toBe(33)
    expect(percent({ done: 0, total: 0 })).toBe(0)
  })
})

describe('buildSnapshot', () => {
  it('stamps the date and repo', () => {
    const snap = buildSnapshot(
      { repo: { stargazers_count: 1 }, contributors: [user('a', 2)], epics: [] },
      'o/r',
      new Date('2026-01-02T03:04:05Z'),
    )
    expect(snap.generated_at).toBe('2026-01-02T03:04:05.000Z')
    expect(snap.repo).toBe('o/r')
    expect(snap.stats.contributors).toBe(1)
  })
})

describe('the committed snapshot', () => {
  it('has no bots and matches its own contributor count', () => {
    expect(CONTRIBUTORS.some((c) => /\[bot\]$/.test(c.login))).toBe(false)
    expect(GITHUB_STATS.contributors).toBe(CONTRIBUTORS.length)
  })

  it('never lists an epic in two groups', () => {
    const all = [...ROADMAP.inProgress, ...ROADMAP.planned, ...ROADMAP.shipped].map((e) => e.number)
    expect(new Set(all).size).toBe(all.length)
  })
})
