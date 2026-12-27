#!/usr/bin/env node
// Fetch the repo's GitHub stats, contributors and epics at build time and
// write src/generated/github.json (plus github.fallback.json locally when not
// running in CI). Parsing lives in src/lib/github.ts, imported directly (Node
// strips the types). Any piece that fails keeps its value from the committed
// file, then from the fallback; the build never fails because of GitHub.
// Set GITHUB_TOKEN to raise the rate limit (CI has it).

import { writeFile, mkdir } from 'node:fs/promises'
import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const outPath = path.resolve(__dirname, '../src/generated/github.json')
const fallbackPath = path.resolve(__dirname, '../src/generated/github.fallback.json')

const REPO = process.env.GITHUB_REPOSITORY || 'pauloedspinho20/OpenAxe'
const API = `https://api.github.com/repos/${REPO}`
/** Pages of 100 to read at most per list (contributors, epics). */
const MAX_PAGES = 5

const headers = {
  Accept: 'application/vnd.github+json',
  'X-GitHub-Api-Version': '2022-11-28',
  'User-Agent': 'openaxe-landing-build',
}
if (process.env.GITHUB_TOKEN) headers.Authorization = `Bearer ${process.env.GITHUB_TOKEN}`

async function getJson(url) {
  const res = await fetch(url, { headers })
  if (!res.ok) throw new Error(`${url} → ${res.status} ${(await res.text()).slice(0, 200)}`)
  return res.json()
}

async function getPages(url) {
  const all = []
  for (let page = 1; page <= MAX_PAGES; page += 1) {
    const sep = url.includes('?') ? '&' : '?'
    const data = await getJson(`${url}${sep}per_page=100&page=${page}`)
    if (!Array.isArray(data)) throw new Error(`${url} did not return a list`)
    all.push(...data)
    if (data.length < 100) break
  }
  return all
}

function readSnapshot(file) {
  try {
    return existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : null
  } catch {
    return null
  }
}

async function settle(label, fn) {
  try {
    return await fn()
  } catch (err) {
    console.warn(`[fetch-github] ${label} failed (${String(err)})`)
    return undefined
  }
}

/** Prettier's JSON style when Prettier is installed, so the committed file passes format:check. */
async function formatJson(value) {
  const raw = JSON.stringify(value, null, 2) + '\n'
  try {
    const prettier = await import('prettier')
    const config = (await prettier.resolveConfig(outPath)) ?? {}
    return await prettier.format(raw, { ...config, plugins: [], parser: 'json', filepath: outPath })
  } catch {
    return raw
  }
}

async function main() {
  await mkdir(path.dirname(outPath), { recursive: true })
  const previous = readSnapshot(outPath) ?? readSnapshot(fallbackPath)

  let lib
  try {
    lib = await import('../src/lib/github.ts')
  } catch (err) {
    console.warn(
      `[fetch-github] can't load src/lib/github.ts (${String(err)}); keeping the committed data`,
    )
    return
  }

  const [repo, contributors, epics] = await Promise.all([
    settle('repo', () => getJson(API)),
    settle('contributors', () => getPages(`${API}/contributors`)),
    settle('epics', () => getPages(`${API}/issues?labels=epic&state=all`)),
  ])

  if (repo === undefined && contributors === undefined && epics === undefined) {
    if (previous) {
      console.warn('[fetch-github] every request failed; keeping the committed data')
      if (!existsSync(outPath)) await writeFile(outPath, JSON.stringify(previous, null, 2) + '\n')
    } else {
      console.warn('[fetch-github] every request failed and there is no committed data')
    }
    return
  }

  const now = new Date()
  const fresh = lib.buildSnapshot(
    { repo: repo ?? {}, contributors: contributors ?? [], epics: epics ?? [] },
    REPO,
    now,
  )
  const snapshot = {
    ...fresh,
    contributors: contributors !== undefined ? fresh.contributors : (previous?.contributors ?? []),
    epics: epics !== undefined ? fresh.epics : (previous?.epics ?? []),
  }
  snapshot.stats =
    repo !== undefined
      ? { ...fresh.stats, contributors: snapshot.contributors.length }
      : { ...(previous?.stats ?? fresh.stats), contributors: snapshot.contributors.length }

  const json = await formatJson(snapshot)
  await writeFile(outPath, json, 'utf8')
  if (!process.env.CI) await writeFile(fallbackPath, json, 'utf8')
  console.log(
    `[fetch-github] ${snapshot.stats.stars} stars, ${snapshot.contributors.length} contributors, ${snapshot.epics.length} epics → ${outPath}`,
  )
}

await main()
