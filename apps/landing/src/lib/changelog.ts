/**
 * The /changelog page's data, parsed from the repo's CHANGELOG.md at build
 * time. It isn't copied into the site like the dev docs: the release job
 * rewrites CHANGELOG.md on main, and a committed copy would be stale after
 * every release.
 */

export interface ChangelogSection {
  /** "Added", "Fixed" or "Changed". */
  title: string
  /** Each entry as HTML (see renderEntry). */
  entries: string[]
}

export interface ChangelogVersion {
  version: string
  /** `YYYY-MM-DD`, or undefined if the heading has none. */
  date?: string
  sections: ChangelogSection[]
  /** For a release whose only entries were release merges or a bump: a line saying so, as HTML. */
  note?: string
}

/** Release-merge commits ("Dev to main (#462)") and version bumps say nothing to a reader. */
const NOISE = /^(dev to main\b|manual patch bump\b|merge (branch|pull request)\b)/i

/**
 * Every released version, newest first as the file has them. `[Unreleased]`
 * is left out. A version left with no entries after the noise filter gets a
 * note instead, pointing at its release pull request when there is one.
 */
export function parseChangelog(markdown: string, repoUrl: string): ChangelogVersion[] {
  const versions: ChangelogVersion[] = []
  let version: ChangelogVersion | undefined
  let section: ChangelogSection | undefined
  let entry: string[] | undefined
  /** Release pull requests named by noise entries, per version. */
  const releasePrs = new Map<ChangelogVersion, string[]>()

  const flush = () => {
    if (entry && section && version) {
      const text = entry.join(' ').replace(/\s+/g, ' ').trim()
      if (NOISE.test(text)) {
        const pr = /\(#(\d+)\)/.exec(text)?.[1]
        if (pr) releasePrs.set(version, [...(releasePrs.get(version) ?? []), pr])
      } else if (text) {
        section.entries.push(renderEntry(text, repoUrl))
      }
    }
    entry = undefined
  }

  for (const line of markdown.split('\n')) {
    const heading = /^## \[([^\]]+)\](?:\s*-\s*(\d{4}-\d{2}-\d{2}))?/.exec(line)
    if (heading) {
      flush()
      section = undefined
      version =
        heading[1].toLowerCase() === 'unreleased'
          ? undefined
          : { version: heading[1], date: heading[2], sections: [] }
      if (version) versions.push(version)
      continue
    }
    if (!version) continue
    const sub = /^### (.+)/.exec(line)
    if (sub) {
      flush()
      section = { title: sub[1].trim(), entries: [] }
      version.sections.push(section)
      continue
    }
    if (/^[-*] /.test(line)) {
      flush()
      if (!section) {
        section = { title: 'Changes', entries: [] }
        version.sections.push(section)
      }
      entry = [line.slice(2)]
    } else if (entry && /^\s+\S/.test(line)) {
      entry.push(line.trim())
    } else if (!line.trim()) {
      flush()
    }
  }
  flush()

  for (const v of versions) {
    v.sections = v.sections.filter((s) => s.entries.length > 0)
    if (v.sections.length > 0) continue
    const prs = releasePrs.get(v) ?? []
    v.note =
      prs.length > 0
        ? `This release’s changes weren’t listed one by one. See ${prs
            .map((pr) => `pull request <a href="${repoUrl}/pull/${pr}">#${pr}</a>`)
            .join(' and ')}.`
        : 'A version bump, with no other changes listed.'
  }
  return versions
}

/** A Conventional Commits prefix: `feat(web,ui): `. The section heading already says what type it is. */
const COMMIT_TYPE =
  /^(feat|fix|perf|refactor|docs|style|test|build|ci|chore|revert)(?:\(([^)]+)\))?!?:\s*/i

const escapeHtml = (text: string): string =>
  text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')

/**
 * One entry's inline Markdown as HTML, with its commit type dropped and its
 * scope as a label: code spans, bold and links, with
 * `(#123)` linked to the issue or pull request and a trailing `(abc1234)` to
 * the commit. Everything else is escaped.
 */
export function renderEntry(text: string, repoUrl: string): string {
  const type = COMMIT_TYPE.exec(text)
  const scope = type?.[2] ? `<span class="scope">${escapeHtml(type[2])}</span> ` : ''
  if (type) text = text.slice(type[0].length)
  text = text.charAt(0).toUpperCase() + text.slice(1)
  // Code spans first, so nothing inside them is touched.
  const codes: string[] = []
  let html = text.replace(/`([^`]+)`/g, (_, code: string) => {
    codes.push(`<code>${escapeHtml(code)}</code>`)
    return `\uE000${codes.length - 1}\uE000`
  })
  html = escapeHtml(html)
  html = html.replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, (_, label: string, href: string) => {
    const url = /^https?:\/\//.test(href)
      ? href
      : `${repoUrl}/blob/dev/${href.replace(/^\.\//, '')}`
    return `<a href="${url}">${label}</a>`
  })
  html = html.replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>')
  html = html.replace(/\(#(\d+)\)/g, `(<a href="${repoUrl}/issues/$1">#$1</a>)`)
  html = html.replace(
    /\s*\(([0-9a-f]{7,40})\)$/,
    ` <a class="commit" href="${repoUrl}/commit/$1" aria-label="Commit $1">$1</a>`,
  )
  return scope + html.replace(/\uE000(\d+)\uE000/g, (_, i: string) => codes[Number(i)])
}

/** The anchor for a version: `#v0.20.0`. */
export const versionId = (version: string): string => `v${version}`
