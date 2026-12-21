import { readFileSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { parseChangelog, renderEntry } from './changelog'

const REPO = 'https://github.com/o/r'

const SAMPLE = `# Changelog

Intro text.

## [Unreleased]
- not shown

## [1.1.0] - 2026-12-16
### Added
- feat(web): a thing (#644) (31d7450)
- feat: a long entry
  that wraps onto a second line

### Fixed
- Dev to main (#462) (3c8e545)

## [1.0.0] - 2026-11-01
- First release, with \`a <b> code\` span
`

describe('parseChangelog', () => {
  const versions = parseChangelog(SAMPLE, REPO)

  it('skips Unreleased and keeps the order', () => {
    expect(versions.map((v) => [v.version, v.date])).toEqual([
      ['1.1.0', '2026-12-16'],
      ['1.0.0', '2026-11-01'],
    ])
  })

  it('joins wrapped entries and drops release-merge noise and empty sections', () => {
    const [latest] = versions
    expect(latest.sections.map((s) => s.title)).toEqual(['Added'])
    expect(latest.sections[0].entries[1]).toBe('A long entry that wraps onto a second line')
  })

  it('keeps a release with only noise, with a note', () => {
    const only = parseChangelog(
      '## [0.4.2] - 2026-11-23\n### Changed\n- Dev to main (#462) (3c8e545)\n\n## [0.2.9] - 2026-09-16\n- Manual patch bump via workflow_dispatch\n',
      REPO,
    )
    expect(only.map((v) => [v.version, v.sections.length])).toEqual([
      ['0.4.2', 0],
      ['0.2.9', 0],
    ])
    expect(only[0].note).toContain(`<a href="${REPO}/pull/462">#462</a>`)
    expect(only[1].note).toMatch(/version bump/)
  })

  it('files entries with no section under Changes', () => {
    expect(versions[1].sections[0].title).toBe('Changes')
  })

  it('parses the real changelog', () => {
    const file = readFileSync(path.resolve(__dirname, '../../../../CHANGELOG.md'), 'utf8')
    const real = parseChangelog(file, REPO)
    expect(real.length).toBeGreaterThan(10)
    for (const v of real) expect(v.version).toMatch(/^\d+\.\d+\.\d+/)
  })
})

describe('renderEntry', () => {
  it('links issues and commits', () => {
    expect(renderEntry('fix(core): x (#644) (31d7450)', REPO)).toBe(
      `<span class="scope">core</span> X (<a href="${REPO}/issues/644">#644</a>) <a class="commit" href="${REPO}/commit/31d7450" aria-label="Commit 31d7450">31d7450</a>`,
    )
  })

  it('escapes HTML and keeps code spans literal', () => {
    expect(renderEntry('a <b> and `x <y> **z**`', REPO)).toBe(
      'A &lt;b&gt; and <code>x &lt;y&gt; **z**</code>',
    )
  })

  it('renders bold and points relative links at GitHub', () => {
    expect(renderEntry('**Docs:** see [here](./CONTRIBUTING.md#x)', REPO)).toBe(
      `<strong>Docs:</strong> see <a href="${REPO}/blob/dev/CONTRIBUTING.md#x">here</a>`,
    )
  })
})
