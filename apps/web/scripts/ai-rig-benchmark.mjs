#!/usr/bin/env node
/**
 * Benchmark of the AI rig builder: 30 prompts through the real model, scored against what each
 * should give (`src/ai/benchmark/cases.ts`). See `src/ai/README.md`.
 *
 *   pnpm --filter @openaxe/web bench:rigs [options]
 *
 *   --model=<WebLLM id>   default: the builder's own. Another is downloaded on first use.
 *   --only=<text,text>    cases whose id contains one of these
 *   --repeat=<n>          runs each case n times and counts how often the rig is the same
 *   --label=<name>        name of the result files, default: the model's
 *   --compare=<file>      a result file to compare with
 *
 * It needs Google Chrome, as Playwright's own browsers have no GPU when headless. The model stays
 * in a browser profile of its own, `~/.cache/openaxe/rig-benchmark`.
 */
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'
import { chromium } from '@playwright/test'
import { createServer } from 'vite'

const WEB = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const OUT = path.join(WEB, 'bench-results')
const PROFILE = path.join(os.homedir(), '.cache/openaxe/rig-benchmark')
/** Fixed: the browser keeps the model per address. */
const PORT = 5198
const PAGE = `http://localhost:${PORT}/rig-benchmark`

const { values: options } = parseArgs({
  options: {
    model: { type: 'string', default: 'Qwen2.5-1.5B-Instruct-q4f16_1-MLC' },
    only: { type: 'string' },
    repeat: { type: 'string', default: '1' },
    label: { type: 'string' },
    compare: { type: 'string' },
  },
})
const { model } = options
const label = options.label ?? model
const repeat = Math.max(1, Number(options.repeat) || 1)

const percent = (part, all) => (all === 0 ? '-' : `${Math.round((100 * part) / all)}%`)
const seconds = (ms) => `${(ms / 1000).toFixed(1)} s`
const median = (values) => values.toSorted((a, b) => a - b)[Math.floor(values.length / 2)] ?? 0

function summarize(results) {
  const checks = results.flatMap((r) => r.checks)
  const paths = results.filter((r) => r.group === 'paths')
  const about = (rows, kind) => rows.flatMap((r) => r.checks).filter((c) => c.about === kind)
  const rate = (list) => percent(list.filter((c) => c.ok).length, list.length)
  const groups = [...new Set(results.map((r) => r.group))]
  const repeated = results.filter((r) => r.same !== undefined)
  return [
    ['Rigs fully right', `${results.filter((r) => r.ok).length} of ${results.length}`],
    ...groups.map((group) => {
      const rows = results.filter((r) => r.group === group)
      return [`Fully right, ${group}`, `${rows.filter((r) => r.ok).length} of ${rows.length}`]
    }),
    ['Checks passed', rate(checks)],
    ['Gear checks', rate(about(results, 'gear'))],
    ['Scene checks', rate(about(results, 'scenes'))],
    [
      'Parallel prompts with the right paths, first try',
      percent(
        paths.filter((r) => !r.retried && !r.error && about([r], 'paths').every((c) => c.ok))
          .length,
        paths.length,
      ),
    ],
    [
      'Valid rig, after one retry',
      percent(
        results.filter((r) => !r.error && about([r], 'valid').every((c) => c.ok)).length,
        results.length,
      ),
    ],
    ['Asked twice', `${results.filter((r) => r.retried).length} of ${results.length}`],
    ...(repeated.length > 0
      ? [['Same rig every time', `${repeated.filter((r) => r.same).length} of ${repeated.length}`]]
      : []),
    ['Median time', seconds(median(results.map((r) => r.ms)))],
    ['Longest silence', seconds(Math.max(...results.map((r) => r.longestSilenceMs)))],
  ]
}

function report({ results, before }) {
  const now = summarize(results)
  const then = before && new Map(summarize(before.results))
  const row = (cells) => `| ${cells.join(' | ')} |`
  const old = new Map(before?.results.map((r) => [r.id, r]))
  return [
    `# AI rig benchmark: ${label}`,
    '',
    `Model \`${model}\`, ${new Date().toISOString().slice(0, 10)}, ${os.cpus()[0].model}.`,
    '',
    row(['Measure', ...(then ? [before.label] : []), label]),
    row(['---', ...(then ? ['---'] : []), '---']),
    ...now.map(([name, value]) => row([name, ...(then ? [then.get(name) ?? '-'] : []), value])),
    '',
    row(['Case', ...(then ? [before.label] : []), label, 'What failed']),
    row(['---', ...(then ? ['---'] : []), '---', '---']),
    ...results.map((r) => {
      const score = ({ checks }) => `${checks.filter((c) => c.ok).length}/${checks.length}`
      const failed =
        r.error ??
        r.checks
          .filter((c) => !c.ok)
          .map((c) => c.what)
          .join('; ')
      return row([
        r.id,
        ...(then ? [old.has(r.id) ? score(old.get(r.id)) : '-'] : []),
        score(r),
        failed.replaceAll('|', '/'),
      ])
    }),
    '',
  ].join('\n')
}

const before = options.compare && JSON.parse(await readFile(options.compare, 'utf8'))
const server = await createServer({
  root: WEB,
  logLevel: 'error',
  // Found late, it would make Vite reload the page during the run.
  optimizeDeps: { include: ['@mlc-ai/web-llm'] },
  server: { port: PORT, strictPort: true, hmr: false, watch: null },
})
await server.listen()
let browser
try {
  await mkdir(PROFILE, { recursive: true })
  browser = await chromium.launchPersistentContext(PROFILE, {
    channel: 'chrome',
    args: ['--enable-unsafe-webgpu'],
  })
  const page = await browser.newPage()
  page.on('pageerror', (err) => console.error('[page]', err.message))
  // The modules alone, without the app.
  await page.route(PAGE, (route) => route.fulfill({ contentType: 'text/html', body: '<p>' }))
  await page.goto(PAGE)
  let shown = ''
  await page.exposeFunction('reportLoad', ({ phase, progress, detail }) => {
    const text = `${phase} ${Math.floor(progress * 10) * 10}%`
    if (text !== shown) console.log(`${text}${detail ? `, ${detail}` : ''}`)
    shown = text
  })
  const module = '/src/ai/benchmark/run.ts'
  await page.evaluate(
    async ([url, id]) => (await import(url)).load(id, globalThis.reportLoad),
    [module, model],
  )
  const cases = await page.evaluate(async (url) => (await import(url)).caseList(), module)
  const wanted = options.only?.split(',')
  const chosen = cases.filter(({ id }) => !wanted || wanted.some((text) => id.includes(text)))
  if (chosen.length === 0) throw new Error(`No case matches ${options.only}`)

  const results = []
  for (const [i, { id }] of chosen.entries()) {
    const runs = []
    for (let n = 0; n < repeat; n++) {
      runs.push(
        await page.evaluate(
          async ([url, m, c]) => (await import(url)).runCase(m, c),
          [module, model, id],
        ),
      )
    }
    const [first] = runs
    const rigs = new Set(runs.map((r) => JSON.stringify(r.blueprint)))
    results.push({ ...first, ...(repeat > 1 && { same: rigs.size === 1 && !first.error }) })
    const passed = first.checks.filter((c) => c.ok).length
    console.log(
      `${String(i + 1).padStart(2)}/${chosen.length} ${first.ok ? 'ok  ' : 'FAIL'} ${id} ${passed}/${first.checks.length} ${seconds(first.ms)}${first.retried ? `, retried: ${first.retried}` : ''}${first.error ? `, error: ${first.error}` : ''}`,
    )
  }

  await mkdir(OUT, { recursive: true })
  const file = path.join(OUT, label.replace(/[^\w.-]+/g, '-'))
  await writeFile(`${file}.json`, JSON.stringify({ label, model, results }, null, 2))
  const text = report({ results, before })
  await writeFile(`${file}.md`, text)
  console.log(`\n${text}\nWritten to ${path.relative(process.cwd(), file)}.{json,md}`)
} finally {
  await browser?.close()
  await server.close()
}
