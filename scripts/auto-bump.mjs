#!/usr/bin/env node
// Determines the next semver from conventional commits since the last tag
// and bumps VERSION + package.json files + CHANGELOG.md.
// Designed to run in CI on push to main — no manual VERSION edits needed.
//
// Rules (semver, with 0.y.z handling — before 1.0 breaking = minor):
//   BREAKING CHANGE or `feat!:` / `fix!:`  → major (0.y.z → 0.(y+1).0, ≥1.0.0 → major)
//   `feat:` / `feat(scope):`               → minor (0.1.0 → 0.2.0)
//   `fix:` / `perf:` / `refactor:` etc.   → patch
//   `chore:` / `docs:` / `ci:` / `build:` → patch (unless BREAKING)
//   No commits since last tag              → no bump (exit 0)
// Usage:
//   node scripts/auto-bump.mjs --dry-run   # print what would happen
//   node scripts/auto-bump.mjs             # write VERSION, sync, update CHANGELOG
//   node scripts/auto-bump.mjs --tag       # also create annotated tag vX.Y.Z
import { execFileSync } from 'node:child_process'
import { readFileSync, writeFileSync, existsSync } from 'node:fs'
import { join, dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)))
const VERSION_PATH = join(ROOT, 'VERSION')
const CHANGELOG_PATH = join(ROOT, 'CHANGELOG.md')
const DRY_RUN = process.argv.includes('--dry-run')
const DO_TAG = process.argv.includes('--tag')

function git(args) {
  return execFileSync('git', args, { encoding: 'utf8', cwd: ROOT }).trim()
}

function getCurrentVersion() {
  const v = readFileSync(VERSION_PATH, 'utf8').trim()
  if (!/^\d+\.\d+\.\d+$/.test(v)) throw new Error(`Invalid VERSION: ${v}`)
  return v
}

function getLastTag() {
  try {
    const tag = git(['describe', '--tags', '--abbrev=0', '--match', 'v[0-9]*'])
    if (!/^v\d+\.\d+\.\d+$/.test(tag)) return null
    return tag
  } catch {
    return null
  }
}

export function parseGitLog(log) {
  if (!log) return []
  return log
    .split('\x1f')
    .map((raw) => {
      const [body = '', hash = '', author = '', date = ''] = raw.split('\x1e')
      const trimmedBody = body.trim()
      const lines = trimmedBody.split('\n')
      const subject = (lines[0] || '').trim()
      return {
        subject,
        body: trimmedBody,
        hash: hash.trim(),
        author: author.trim(),
        date: date.trim(),
      }
    })
    .filter((c) => c.subject)
}

function getCommitsSince(tag) {
  const range = tag ? `${tag}..HEAD` : 'HEAD'
  const log = git(['log', range, '--pretty=format:%B%x1e%H%x1e%an%x1f', '--no-merges'])
  return parseGitLog(log)
}

export function isBreakingCommit(commit) {
  const s = commit.subject || ''
  const b = commit.body || ''
  return /BREAKING CHANGE:/.test(b) || /BREAKING-CHANGE:/.test(b) || /^[a-z]+(\(.+\))?!:/.test(s)
}

export function determineBump(commits, current) {
  let hasBreaking = false
  let hasFeat = false
  let hasFix = false

  for (const c of commits) {
    const s = c.subject
    // BREAKING CHANGE in body or `!` after type/scope
    if (isBreakingCommit(c)) {
      hasBreaking = true
      break
    }
    if (/^feat(\(.+\))?:/.test(s)) hasFeat = true
    else if (/^(fix|perf|refactor|chore|docs|ci|build|test)(\(.+\))?:/.test(s)) hasFix = true
    else if (s) hasFix = true // unknown type → patch
  }

  const [major] = current.split('.').map(Number)
  if (hasBreaking) return major === 0 ? 'minor' : 'major'
  if (hasFeat) return 'minor'
  if (hasFix) return 'patch'
  return null
}

export function incVersion(current, bump) {
  let [major, minor, patch] = current.split('.').map(Number)
  if (bump === 'major') {
    major += 1
    minor = 0
    patch = 0
  } else if (bump === 'minor') {
    minor += 1
    patch = 0
  } else if (bump === 'patch') {
    patch += 1
  }
  return `${major}.${minor}.${patch}`
}

export function groupCommits(commits) {
  const breaking = commits.filter((c) => isBreakingCommit(c))
  const added = commits.filter((c) => /^feat/.test(c.subject))
  const fixed = commits.filter((c) => /^(fix|perf)/.test(c.subject))
  const changed = commits.filter((c) => !/^feat/.test(c.subject) && !/^(fix|perf)/.test(c.subject))
  return { breaking, added, fixed, changed }
}

function updateChangelog(nextVersion, commits, lastTag) {
  if (!existsSync(CHANGELOG_PATH)) return
  let changelog = readFileSync(CHANGELOG_PATH, 'utf8')
  const date = new Date().toISOString().slice(0, 10)
  const header = `## [${nextVersion}] - ${date}`

  const { added: feat, fixed: fix, changed: other } = groupCommits(commits)

  let notes = ''
  if (feat.length) {
    notes += '\n### Added\n'
    for (const c of feat) notes += `- ${c.subject} (${c.hash?.slice(0, 7) || ''})\n`
  }
  if (fix.length) {
    notes += '\n### Fixed\n'
    for (const c of fix) notes += `- ${c.subject} (${c.hash?.slice(0, 7) || ''})\n`
  }
  if (other.length) {
    notes += '\n### Changed\n'
    for (const c of other) notes += `- ${c.subject} (${c.hash?.slice(0, 7) || ''})\n`
  }
  if (!notes) notes = `\n- ${commits.length} commit(s) since ${lastTag || 'initial'}\n`

  const entry = `${header}${notes}\n`
  // Insert after ## [Unreleased] section
  if (changelog.includes('## [Unreleased]')) {
    changelog = changelog.replace('## [Unreleased]', `## [Unreleased]\n\n${entry}`)
  } else {
    changelog = entry + '\n' + changelog
  }
  if (DRY_RUN) {
    console.log('--- CHANGELOG preview ---\n' + entry)
  } else {
    writeFileSync(CHANGELOG_PATH, changelog)
  }
}

// ── main ──
function main() {
  const current = getCurrentVersion()
  const lastTag = getLastTag()
  const commits = getCommitsSince(lastTag)

  console.log(`Current version: ${current}`)
  console.log(`Last tag: ${lastTag || '(none)'}`)
  console.log(`Commits since last tag: ${commits.length}`)
  commits.slice(0, 10).forEach((c) => console.log(`  - ${c.subject}`))
  if (commits.length > 10) console.log(`  ... and ${commits.length - 10} more`)

  if (commits.length === 0) {
    console.log('No commits since last tag — nothing to bump.')
    process.exit(0)
  }

  const bump = determineBump(commits, current)
  if (!bump) {
    console.log('No relevant commits — skipping bump.')
    process.exit(0)
  }

  const next = incVersion(current, bump)
  console.log(`Bump: ${bump} → ${current} → ${next}`)

  if (DRY_RUN) {
    console.log(`(dry-run) would write VERSION=${next}, run sync-version, update CHANGELOG`)
    process.exit(0)
  }

  // write VERSION
  writeFileSync(VERSION_PATH, next + '\n')
  console.log(`Wrote ${VERSION_PATH} → ${next}`)

  // sync package.json files
  execFileSync(process.execPath, ['scripts/sync-version.mjs'], { encoding: 'utf8', cwd: ROOT })
  console.log('Synced package.json files via sync-version.mjs')

  // update CHANGELOG
  updateChangelog(next, commits, lastTag)
  console.log('Updated CHANGELOG.md')

  if (DO_TAG) {
    git([
      'add',
      'VERSION',
      'CHANGELOG.md',
      'package.json',
      'apps/web/package.json',
      'apps/desktop/package.json',
      'apps/landing/package.json',
      'packages/ui/package.json',
    ])
    git(['commit', '-m', `chore(release): ${next}`])
    git(['tag', '-a', `v${next}`, '-m', `v${next}`])
    console.log(`Committed and tagged v${next}`)
    console.log('Push with: git push && git push --tags')
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main()
}
