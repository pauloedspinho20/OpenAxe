#!/usr/bin/env node
// Generates the PR title and changelog body for a `dev → main` release PR.
// Excludes merge commits, previews the predicted semver bump, groups changes
// like CHANGELOG.md, and appends a full chronological list of all commits.
//
// Usage:
//   node scripts/release-pr-changelog.mjs
//   node scripts/release-pr-changelog.mjs --base origin/main --head origin/dev
//   node scripts/release-pr-changelog.mjs --json
//   GH_TOKEN=... node scripts/release-pr-changelog.mjs --apply --pr 123
import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { determineBump, groupCommits, incVersion, parseGitLog } from './auto-bump.mjs'

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)))
const VERSION_PATH = join(ROOT, 'VERSION')

export const START_MARKER = '<!-- release-changelog:start -->'
export const END_MARKER = '<!-- release-changelog:end -->'
export const MAX_BODY_CHARS = 60000

function git(args) {
  return execFileSync('git', args, { encoding: 'utf8', cwd: ROOT }).trim()
}

function tryGit(args) {
  try {
    return git(args)
  } catch {
    return null
  }
}

function readCurrentVersion(baseRef) {
  const fromBase = tryGit(['show', `${baseRef}:VERSION`])
  const v = (fromBase ?? readFileSync(VERSION_PATH, 'utf8')).trim()
  if (!/^\d+\.\d+\.\d+$/.test(v)) {
    throw new Error(`Invalid VERSION: ${v}`)
  }
  return v
}

function resolveCompareInfo(baseRef, headRef, repo) {
  const baseSha = git(['rev-parse', baseRef])
  const headSha = git(['rev-parse', headRef])
  const headShort = headSha.slice(0, 8)
  const baseShort = baseSha.slice(0, 8)

  let compareFrom = baseShort
  const tag = tryGit(['describe', '--tags', '--abbrev=0', '--match', 'v[0-9]*', baseRef])
  if (tag) {
    const tagSha = tryGit(['rev-parse', `${tag}^{commit}`])
    if (tagSha === baseSha) {
      compareFrom = tag
    }
  }

  const compareUrl = `https://github.com/${repo}/compare/${compareFrom}...${headShort}`
  return { compareFrom, headShort, compareUrl }
}

function getCommitsBetween(baseRef, headRef) {
  const log = git([
    'log',
    `${baseRef}..${headRef}`,
    '--no-merges',
    '--date=short',
    '--pretty=format:%B%x1e%H%x1e%an%x1e%ad%x1f',
  ])
  return parseGitLog(log)
}

function formatGroupedCommit(c, repo) {
  const shortSha = (c.hash || '').slice(0, 7)
  if (shortSha && c.hash) {
    return `- ${c.subject} ([\`${shortSha}\`](https://github.com/${repo}/commit/${c.hash}))`
  }
  return `- ${c.subject}`
}

function formatChronologicalCommit(c, repo) {
  const shortSha = (c.hash || '').slice(0, 7)
  const shaPart =
    shortSha && c.hash ? `[\`${shortSha}\`](https://github.com/${repo}/commit/${c.hash}) ` : ''
  const authorPart = c.author ? ` — ${c.author}` : ''
  const datePart = c.date ? ` (${c.date})` : ''
  return `- ${shaPart}${c.subject}${authorPart}${datePart}`
}

export function isDefaultPrTemplate(body) {
  const normalized = (body || '').replace(/\r\n/g, '\n').trim()
  if (!normalized) return false
  return (
    normalized.startsWith('# Pull Request') &&
    normalized.includes('<!-- What does this change and why?') &&
    !/- \[[xX]\]/.test(normalized)
  )
}

export function mergePrBody(existingBody, generatedBlock) {
  const normalized = (existingBody || '').replace(/\r\n/g, '\n')
  const startIdx = normalized.indexOf(START_MARKER)
  const endIdx = normalized.indexOf(END_MARKER)

  if (startIdx !== -1 && endIdx !== -1 && startIdx < endIdx) {
    const before = normalized.slice(0, startIdx)
    const after = normalized.slice(endIdx + END_MARKER.length)
    return `${before}${generatedBlock}${after}`
  }

  if (!normalized.trim() || isDefaultPrTemplate(normalized)) {
    return generatedBlock
  }

  return `${normalized.trimEnd()}\n\n${generatedBlock}`
}

export function buildReleasePrContent({
  currentVersion,
  commits,
  repo,
  compareFrom,
  headShort,
  compareUrl,
}) {
  const bump = commits.length > 0 ? determineBump(commits, currentVersion) : null
  const nextVersion = bump ? incVersion(currentVersion, bump) : null
  const title = nextVersion ? `Release v${nextVersion} (dev → main)` : 'Release: dev → main'

  if (commits.length === 0) {
    const body = [
      START_MARKER,
      '## Release Preview: no new commits',
      '',
      `No non-merge commits found between \`${compareFrom}\` and \`${headShort}\`.`,
      END_MARKER,
    ].join('\n')
    return { title, body, currentVersion, nextVersion, bump, commitCount: 0 }
  }

  const { breaking, added, fixed, changed } = groupCommits(commits)

  const headerLines = [
    nextVersion
      ? `## Release Preview: \`v${currentVersion}\` → \`v${nextVersion}\` (\`${bump}\`)`
      : `## Release Preview: \`v${currentVersion}\` (no version bump)`,
    '',
    `**Commits:** ${commits.length} (excluding merge commits) | **Full diff:** [\`${compareFrom}...${headShort}\`](${compareUrl})`,
  ]

  const groupedLines = []
  const sections = [
    ['Breaking Changes', breaking],
    ['Added', added],
    ['Fixed', fixed],
    ['Changed', changed],
  ]

  for (const [heading, items] of sections) {
    if (items.length === 0) continue
    groupedLines.push('', `### ${heading}`, '')
    for (const c of items) {
      groupedLines.push(formatGroupedCommit(c, repo))
    }
  }

  const allCommitLines = commits.map((c) => formatChronologicalCommit(c, repo))

  const renderBody = (visibleCommits, omittedCount) => {
    const lines = [
      START_MARKER,
      ...headerLines,
      ...groupedLines,
      '',
      `### All Commits (${commits.length})`,
      '',
      ...visibleCommits,
    ]
    if (omittedCount > 0) {
      lines.push(`- … and ${omittedCount} more commit(s) (see [full diff](${compareUrl}))`)
    }
    lines.push(END_MARKER)
    return lines.join('\n')
  }

  let body = renderBody(allCommitLines, 0)
  if (body.length > MAX_BODY_CHARS) {
    let keep = allCommitLines.length
    while (keep > 0 && body.length > MAX_BODY_CHARS) {
      keep -= 1
      body = renderBody(allCommitLines.slice(0, keep), allCommitLines.length - keep)
    }
  }

  return {
    title,
    body,
    currentVersion,
    nextVersion,
    bump,
    commitCount: commits.length,
  }
}

function parseArgs(argv) {
  const opts = {
    base: 'origin/main',
    head: 'HEAD',
    repo: process.env.GITHUB_REPOSITORY || 'pauloedspinho20/OpenAxe',
    json: false,
    apply: false,
    pr: null,
  }

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]
    if (arg === '--base') {
      opts.base = argv[++i]
    } else if (arg.startsWith('--base=')) {
      opts.base = arg.slice('--base='.length)
    } else if (arg === '--head') {
      opts.head = argv[++i]
    } else if (arg.startsWith('--head=')) {
      opts.head = arg.slice('--head='.length)
    } else if (arg === '--repo') {
      opts.repo = argv[++i]
    } else if (arg.startsWith('--repo=')) {
      opts.repo = arg.slice('--repo='.length)
    } else if (arg === '--pr') {
      opts.pr = argv[++i]
    } else if (arg.startsWith('--pr=')) {
      opts.pr = arg.slice('--pr='.length)
    } else if (arg === '--json') {
      opts.json = true
    } else if (arg === '--apply') {
      opts.apply = true
    } else {
      throw new Error(`Unknown argument: ${arg}`)
    }
  }

  return opts
}

async function applyToPullRequest({ repo, prNumber, title, body, commitCount }) {
  const token = process.env.GH_TOKEN || process.env.GITHUB_TOKEN
  if (!token) {
    throw new Error('GH_TOKEN or GITHUB_TOKEN environment variable is required for --apply')
  }
  if (!prNumber) {
    throw new Error('--pr <number> is required when using --apply')
  }

  const url = `https://api.github.com/repos/${repo}/pulls/${prNumber}`
  const headers = {
    Authorization: `Bearer ${token}`,
    Accept: 'application/vnd.github+json',
    'X-GitHub-Api-Version': '2022-11-28',
    'Content-Type': 'application/json',
  }

  const getRes = await fetch(url, { headers })
  if (!getRes.ok) {
    throw new Error(`Failed to fetch PR #${prNumber}: ${getRes.status} ${await getRes.text()}`)
  }
  const pr = await getRes.json()
  const existingBody = (pr.body ?? '').replace(/\r\n/g, '\n')
  const nextBody = mergePrBody(existingBody, body)

  if (pr.title === title && existingBody === nextBody) {
    console.log(`PR #${prNumber} is already up to date.`)
    return
  }

  const patchRes = await fetch(url, {
    method: 'PATCH',
    headers,
    body: JSON.stringify({ title, body: nextBody }),
  })
  if (!patchRes.ok) {
    throw new Error(`Failed to update PR #${prNumber}: ${patchRes.status} ${await patchRes.text()}`)
  }

  console.log(`Updated PR #${prNumber}: "${title}" (${commitCount} commit(s))`)
}

async function main() {
  const opts = parseArgs(process.argv.slice(2))
  const currentVersion = readCurrentVersion(opts.base)
  const { compareFrom, headShort, compareUrl } = resolveCompareInfo(opts.base, opts.head, opts.repo)
  const commits = getCommitsBetween(opts.base, opts.head)

  const result = buildReleasePrContent({
    currentVersion,
    commits,
    repo: opts.repo,
    compareFrom,
    headShort,
    compareUrl,
  })

  if (opts.apply) {
    await applyToPullRequest({
      repo: opts.repo,
      prNumber: opts.pr,
      title: result.title,
      body: result.body,
      commitCount: result.commitCount,
    })
    return
  }

  if (opts.json) {
    console.log(JSON.stringify(result, null, 2))
    return
  }

  console.log(`Title: ${result.title}\n`)
  console.log(result.body)
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((err) => {
    console.error(err instanceof Error ? err.message : err)
    process.exit(1)
  })
}
