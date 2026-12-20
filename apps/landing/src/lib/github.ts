/**
 * Pure parsing of the GitHub REST API responses the site reads at build time
 * (repo stats, contributors, epics). `scripts/fetch-github.mjs` imports this
 * file directly (Node strips the types), so keep it to erasable TypeScript:
 * no enums, no namespaces, no parameter properties, and `import type` only.
 */

/** A contributor as the site shows it. */
export interface Contributor {
  login: string
  avatarUrl: string
  url: string
  contributions: number
}

export interface RepoStats {
  stars: number
  forks: number
  /** GitHub counts open pull requests here too. */
  openIssues: number
  /** Humans only: bots are filtered out. */
  contributors: number
}

/** Checked/total of an epic's checklist (or its GitHub sub-issues). */
export interface Progress {
  done: number
  total: number
}

export interface Epic {
  number: number
  /** Display title, without the "epic:" style prefix. */
  title: string
  url: string
  state: 'open' | 'closed'
  /** `completed`, `not_planned`, … for closed issues. */
  stateReason: string | null
  labels: string[]
  closedAt: string | null
  progress: Progress
}

/** What src/generated/github.json holds. */
export interface GitHubSnapshot {
  generated_at: string
  repo: string
  stats: RepoStats
  contributors: Contributor[]
  epics: Epic[]
}

type Json = Record<string, unknown>

const isObject = (value: unknown): value is Json => typeof value === 'object' && value !== null

const num = (value: unknown): number =>
  typeof value === 'number' && Number.isFinite(value) ? value : 0

const str = (value: unknown): string => (typeof value === 'string' ? value : '')

/** Bot accounts (Dependabot, Actions, Renovate, …) aren't contributors on the wall. */
export function isBot(raw: Json): boolean {
  return raw.type === 'Bot' || /\[bot\]$/i.test(str(raw.login))
}

/** `GET /repos/{o}/{r}/contributors` → humans, most contributions first. */
export function parseContributors(raw: unknown): Contributor[] {
  if (!Array.isArray(raw)) return []
  return raw
    .filter(isObject)
    .filter((c) => !isBot(c) && str(c.login) !== '')
    .map((c) => ({
      login: str(c.login),
      avatarUrl: str(c.avatar_url),
      url: str(c.html_url) || `https://github.com/${str(c.login)}`,
      contributions: num(c.contributions),
    }))
    .sort((a, b) => b.contributions - a.contributions || a.login.localeCompare(b.login))
}

/** `GET /repos/{o}/{r}` + the parsed contributors → the figures the site shows. */
export function parseRepoStats(repo: unknown, contributors: readonly Contributor[]): RepoStats {
  const r = isObject(repo) ? repo : {}
  return {
    stars: num(r.stargazers_count),
    forks: num(r.forks_count),
    openIssues: num(r.open_issues_count),
    contributors: contributors.length,
  }
}

/** Counts GitHub task-list items in a Markdown body: `- [x]` done, `- [ ]` open. */
export function parseChecklist(body: string | null | undefined): Progress {
  let done = 0
  let total = 0
  let inFence = false
  for (const line of (body ?? '').split(/\r?\n/)) {
    if (/^\s*(```|~~~)/.test(line)) {
      inFence = !inFence
      continue
    }
    if (inFence) continue
    const m = /^\s*(?:[-*+]|\d+[.)])\s+\[([ xX])\]\s/.exec(line + ' ')
    if (!m) continue
    total += 1
    if (m[1] !== ' ') done += 1
  }
  return { done, total }
}

/** "epic: Foo", "epic(media): foo", "[Epic] Foo", "feat: foo" → "Foo". */
export function cleanEpicTitle(title: string): string {
  const stripped = title
    .replace(/^\s*\[?epic\]?(?:\([^)]*\))?\s*[:\-–—]?\s*/i, '')
    .replace(/^(?:feat|fix|chore|audit|refactor)(?:\([^)]*\))?:\s*/i, '')
    .trim()
  const text = stripped || title.trim()
  return text.charAt(0).toUpperCase() + text.slice(1)
}

/**
 * `GET /repos/{o}/{r}/issues?labels=epic&state=all` → epics. Pull requests
 * (which the issues endpoint also returns) are skipped. Progress is the body's
 * checklist, or GitHub's sub-issue summary when that tracks more items.
 */
export function parseEpics(raw: unknown): Epic[] {
  if (!Array.isArray(raw)) return []
  return raw
    .filter(isObject)
    .filter((issue) => issue.pull_request === undefined && typeof issue.number === 'number')
    .map((issue) => {
      const checklist = parseChecklist(str(issue.body))
      const sub = isObject(issue.sub_issues_summary) ? issue.sub_issues_summary : {}
      const subTotal = num(sub.total)
      const progress =
        subTotal > checklist.total ? { done: num(sub.completed), total: subTotal } : checklist
      const labels = Array.isArray(issue.labels)
        ? issue.labels
            .map((l) => (typeof l === 'string' ? l : isObject(l) ? str(l.name) : ''))
            .filter(Boolean)
        : []
      return {
        number: num(issue.number),
        title: cleanEpicTitle(str(issue.title)),
        url: str(issue.html_url),
        state: issue.state === 'closed' ? ('closed' as const) : ('open' as const),
        stateReason: typeof issue.state_reason === 'string' ? issue.state_reason : null,
        labels,
        closedAt: typeof issue.closed_at === 'string' ? issue.closed_at : null,
        progress,
      }
    })
}

export interface RoadmapGroups {
  /** Open, with at least one item checked. */
  inProgress: Epic[]
  /** Open, nothing checked yet. */
  planned: Epic[]
  /** Closed as completed within `shippedWithinDays` of `now`, newest first. */
  shipped: Epic[]
}

/** Splits epics into the roadmap's three columns. */
export function groupRoadmap(
  epics: readonly Epic[],
  now: Date,
  shippedWithinDays = 365,
): RoadmapGroups {
  const cutoff = now.getTime() - shippedWithinDays * 24 * 60 * 60 * 1000
  const open = epics.filter((e) => e.state === 'open').sort((a, b) => b.number - a.number)
  const shipped = epics
    .filter(
      (e) =>
        e.state === 'closed' &&
        e.stateReason !== 'not_planned' &&
        e.stateReason !== 'duplicate' &&
        e.closedAt !== null &&
        new Date(e.closedAt).getTime() >= cutoff,
    )
    .sort((a, b) => new Date(b.closedAt!).getTime() - new Date(a.closedAt!).getTime())
  return {
    inProgress: open
      .filter((e) => e.progress.done > 0)
      .sort((a, b) => percent(b.progress) - percent(a.progress) || b.number - a.number),
    planned: open.filter((e) => e.progress.done === 0),
    shipped,
  }
}

/** 0–100, rounded; 0 when there is no checklist. */
export function percent(progress: Progress): number {
  return progress.total > 0 ? Math.round((progress.done / progress.total) * 100) : 0
}

/** The whole snapshot from the three raw responses. */
export function buildSnapshot(
  raw: { repo: unknown; contributors: unknown; epics: unknown },
  repoName: string,
  now: Date,
): GitHubSnapshot {
  const contributors = parseContributors(raw.contributors)
  return {
    generated_at: now.toISOString(),
    repo: repoName,
    stats: parseRepoStats(raw.repo, contributors),
    contributors,
    epics: parseEpics(raw.epics),
  }
}
