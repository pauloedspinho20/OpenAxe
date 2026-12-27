#!/usr/bin/env node
/**
 * Records short, muted VP9 WebM demo clips of key interactive workflows in
 * apps/web using Playwright's video recorder + ffmpeg trimming/optimization,
 * writing directly to apps/landing/public/media/*.webm.
 *
 *   node apps/landing/scripts/capture-demo-videos.mjs
 *   node apps/landing/scripts/capture-demo-videos.mjs --only=scenes-switch,visuals-live
 */
import { execFileSync, spawn } from 'node:child_process'
import { mkdir, mkdtemp, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const landingDir = path.resolve(__dirname, '..')
const repoRoot = path.resolve(landingDir, '../..')
const outDir = path.resolve(landingDir, 'public/media')

const WEB_PORT = 5180
const WEB_URL = `http://127.0.0.1:${WEB_PORT}`
const VIEWPORT = { width: 1280, height: 720 }

const ONLY = (() => {
  const arg = process.argv.find((a) => a.startsWith('--only='))
  return arg ? new Set(arg.slice('--only='.length).split(',').filter(Boolean)) : null
})()
const want = (id) => !ONLY || ONLY.has(id)

const DEMO_SONG_ATEX = [
  '\\title "Midnight Drive"',
  '\\artist "OpenAxe Demo"',
  '\\tempo 104',
  '.',
  '\\track "Lead Guitar"',
  '\\staff {score tabs}',
  '\\tuning (E4 B3 G3 D3 A2 E2)',
  '\\section "Intro" (0.6 2.5 2.4).4 {ch "Em"} 0.6.8 2.5.8 (3.6 2.5 0.4).4 {ch "G"} 3.6.8 5.5.8 |',
  '(2.5 2.4 2.3).4 {ch "D"} 0.4.8 2.3.8 (0.5 2.4 2.3).4 {ch "A"} 2.3.8 0.2.8 |',
].join('\n')

function demoBackingTrackWav(seconds = 16, rate = 44100) {
  const n = seconds * rate
  const data = Buffer.alloc(44 + n * 2)
  data.write('RIFF', 0)
  data.writeUInt32LE(36 + n * 2, 4)
  data.write('WAVEfmt ', 8)
  data.writeUInt32LE(16, 16)
  data.writeUInt16LE(1, 20)
  data.writeUInt16LE(1, 22)
  data.writeUInt32LE(rate, 24)
  data.writeUInt32LE(rate * 2, 28)
  data.writeUInt16LE(2, 32)
  data.writeUInt16LE(16, 34)
  data.write('data', 36)
  data.writeUInt32LE(n * 2, 40)
  for (let i = 0; i < n; i++) {
    const t = i / rate
    const env = Math.exp(-3 * ((t * 1.6) % 1))
    const v = 0.25 * (Math.sin(2 * Math.PI * 110 * t) + 0.5 * Math.sin(2 * Math.PI * 165 * t)) * env
    data.writeInt16LE(Math.round(v * 24000), 44 + i * 2)
  }
  return data
}

async function loadPlaywright() {
  const pwEntry = path.resolve(repoRoot, 'apps/web/node_modules/playwright/index.mjs')
  const mod = await import(pathToFileURL(pwEntry).href)
  return mod.chromium
}

async function waitForServer(url, timeoutMs = 45000) {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    try {
      const res = await fetch(url)
      if (res.ok) return
    } catch {}
    await new Promise((r) => setTimeout(r, 300))
  }
  throw new Error(`Timed out waiting for Vite dev server at ${url}`)
}

async function startWebServer() {
  const child = spawn(
    'pnpm',
    [
      '--filter',
      '@openaxe/web',
      'exec',
      'vite',
      '--bypass-lock',
      '--host',
      '127.0.0.1',
      '--port',
      String(WEB_PORT),
      '--strictPort',
    ],
    { cwd: repoRoot, stdio: 'ignore', detached: true },
  )
  await waitForServer(WEB_URL)
  return () => {
    try {
      process.kill(-child.pid, 'SIGTERM')
    } catch {}
  }
}

async function bootApp(page) {
  await page.route('**/releases-data.json', (route) => route.abort())
  await page.goto(WEB_URL, { waitUntil: 'domcontentloaded' })
  await page.evaluate(() => {
    localStorage.clear()
    localStorage.setItem('openaxe:factory-setup-dismissed', '1')
    localStorage.setItem(
      'openaxe:onboarding-progress',
      JSON.stringify({
        version: 1,
        welcomeCompleted: true,
        completedTours: {},
        seenViewHints: { theory: true, tabs: true, player: true, visuals: true, capture: true },
      }),
    )
  })
  await page.reload({ waitUntil: 'networkidle' })
  const powerDialog = page.getByRole('dialog', { name: 'Power on' })
  await powerDialog.waitFor({ state: 'visible', timeout: 15000 })
  await powerDialog.getByRole('button', { name: 'Power on' }).click()
  await page
    .getByRole('button', { name: 'Power off' })
    .waitFor({ state: 'visible', timeout: 30000 })
  await page.waitForTimeout(300)

  // Start DI loop so meters & visuals react
  await page.getByRole('button', { name: 'INPUT', exact: true }).click()
  const inputDialog = page.getByRole('dialog', { name: 'Input' })
  await inputDialog.waitFor({ state: 'visible' })
  await inputDialog.getByLabel('DI Sample').click()
  await page.getByRole('option', { name: /Neck Pickup Solo/ }).click()
  await inputDialog.getByRole('button', { name: 'Play', exact: true }).click()
  await page.waitForTimeout(200)
  await inputDialog.getByRole('button', { name: 'Close', exact: true }).click()
  await inputDialog.waitFor({ state: 'hidden' })
}

async function recordClip(browser, tmpDir, id, setupAndAct) {
  const ctx = await browser.newContext({
    viewport: VIEWPORT,
    permissions: ['midi', 'microphone'],
    recordVideo: { dir: tmpDir, size: VIEWPORT },
  })
  const page = await ctx.newPage()
  await page.addInitScript(() => {
    const fakeInput = {
      id: 'mc6-pro-1',
      name: 'Morningstar MC6 Pro',
      manufacturer: 'Morningstar Engineering',
      type: 'input',
      state: 'connected',
      connection: 'open',
      onmidimessage: null,
    }
    const fakeAccess = {
      inputs: new Map([[fakeInput.id, fakeInput]]),
      outputs: new Map(),
      onstatechange: null,
      sysexEnabled: false,
    }
    Object.defineProperty(navigator, 'requestMIDIAccess', {
      configurable: true,
      value: async () => fakeAccess,
    })
  })
  const t0 = Date.now()
  let startSec = 0
  let endSec = 0
  let cropFilter = null

  try {
    await bootApp(page)
    const result = await setupAndAct(page, () => (Date.now() - t0) / 1000)
    startSec = result.startSec
    endSec = result.endSec
    cropFilter = result.crop ?? null
  } finally {
    const video = page.video()
    await ctx.close()
    if (video) {
      const rawPath = await video.path()
      const destPath = path.join(outDir, `${id}.webm`)
      const duration = Math.max(1.5, endSec - startSec)
      const args = [
        '-y',
        '-ss',
        startSec.toFixed(2),
        '-i',
        rawPath,
        '-t',
        duration.toFixed(2),
        '-an',
        '-c:v',
        'libvpx-vp9',
        '-crf',
        '32',
        '-b:v',
        '0',
        '-row-mt',
        '1',
      ]
      if (cropFilter) {
        args.push('-vf', cropFilter)
      }
      args.push(destPath)
      execFileSync('ffmpeg', args, { stdio: 'ignore' })
      console.log(`[video] wrote apps/landing/public/media/${id}.webm (${duration.toFixed(1)}s)`)
    }
  }
}

async function main() {
  await mkdir(outDir, { recursive: true })
  const tmpDir = await mkdtemp(path.join(os.tmpdir(), 'openaxe-videos-'))
  const chromium = await loadPlaywright()
  const stopServer = await startWebServer()
  let browser

  try {
    browser = await chromium.launch({
      headless: true,
      args: [
        '--enable-unsafe-webgpu',
        '--enable-gpu',
        '--ignore-gpu-blocklist',
        '--use-angle=metal',
        '--use-fake-device-for-media-stream',
        '--use-fake-ui-for-media-stream',
        '--autoplay-policy=no-user-gesture-required',
      ],
    })

    if (want('scenes-switch')) {
      await recordClip(browser, tmpDir, 'scenes-switch', async (page, nowSec) => {
        // The starter preset's Delay is off, a slapback or a longer echo, so its knobs
        // and the bypassed blocks show what each scene changes.
        await page
          .getByRole('button', { name: 'Delay block - click or Enter to edit, arrow keys to move' })
          .click()
        await page.evaluate(() => document.activeElement?.blur())
        const startSec = nowSec()
        await page.waitForTimeout(500)
        for (const scene of ['3', '4', '5', '6', '1']) {
          await page.keyboard.press(scene)
          await page.waitForTimeout(1000)
        }
        return { startSec, endSec: nowSec() }
      })
    }

    if (want('grid-place-block')) {
      await recordClip(browser, tmpDir, 'grid-place-block', async (page, nowSec) => {
        // The second starter preset leaves room on the grid.
        await page.getByRole('button', { name: 'Next preset', exact: true }).click()
        await page.getByRole('button', { name: '1 Flat', exact: true }).waitFor()
        const startSec = nowSec()
        await page.waitForTimeout(300)
        for (const [row, col, name] of [
          [1, 5, 'Delay'],
          [1, 7, 'Reverb'],
          [2, 3, 'Chorus'],
        ]) {
          await page
            .getByRole('button', { name: `Add a block at row ${row}, column ${col}`, exact: true })
            .click()
          await page.waitForTimeout(350)
          await page.getByRole('menuitem', { name, exact: true }).click()
          await page.waitForTimeout(700)
        }
        return { startSec, endSec: nowSec() }
      })
    }

    if (want('looper-live')) {
      await recordClip(browser, tmpDir, 'looper-live', async (page, nowSec) => {
        await page
          .getByRole('button', { name: 'Add a block at row 1, column 7', exact: true })
          .click()
        await page.getByRole('menuitem', { name: 'Looper', exact: true }).click()
        await page.getByRole('button', { name: /^Looper block/ }).click()
        const press = (name) =>
          page
            .getByRole('group', { name: 'Looper' })
            .getByRole('button', { name, exact: true })
            .click()
        await page.waitForTimeout(300)
        const startSec = nowSec()
        await page.waitForTimeout(500)
        await press('Record')
        await page.waitForTimeout(2500)
        await press('Overdub')
        await page.waitForTimeout(2500)
        await press('Overdub')
        await page.waitForTimeout(1500)
        await press('Undo')
        await page.waitForTimeout(1500)
        await press('Stop')
        await page.waitForTimeout(700)
        return { startSec, endSec: nowSec() }
      })
    }

    if (want('midi-learn-knob')) {
      await recordClip(browser, tmpDir, 'midi-learn-knob', async (page, nowSec) => {
        // Enable MIDI once so right-click "MIDI Learn…" is available on knobs
        await page.getByRole('button', { name: 'MIDI', exact: true }).click()
        const midiDialog = page.getByRole('dialog', { name: 'MIDI CONTROL' })
        await midiDialog.waitFor({ state: 'visible' })
        const enableBtn = midiDialog.getByRole('button', { name: 'Enable MIDI', exact: true })
        if (await enableBtn.isVisible().catch(() => false)) await enableBtn.click()
        await midiDialog.getByRole('button', { name: 'Close', exact: true }).click()
        await midiDialog.waitFor({ state: 'hidden' })

        await page
          .getByRole('button', { name: 'Comp block - click or Enter to edit, arrow keys to move' })
          .click()
        await page.waitForTimeout(250)
        const startSec = nowSec()
        await page.waitForTimeout(400)
        const knob = page.locator('[data-tour="block-inspector"] [role="slider"]').first()
        await knob.click({ button: 'right' })
        await page.waitForTimeout(600)
        await page.getByRole('menuitem', { name: /MIDI Learn/i }).click()
        await page.waitForTimeout(2000)
        return { startSec, endSec: nowSec() }
      })
    }

    if (want('player-loop')) {
      await recordClip(browser, tmpDir, 'player-loop', async (page, nowSec) => {
        await page.getByTitle('Player — backing tracks, speed, pitch, and A-B loops').click()
        const input = page.locator('input[type="file"][accept*=".wav"]').first()
        await input.setInputFiles({
          name: 'OpenAxe Demo - Backing Track.wav',
          mimeType: 'audio/wav',
          buffer: demoBackingTrackWav(),
        })
        const item = page.getByText('Backing Track').first()
        await item.waitFor({ state: 'visible', timeout: 15000 })
        await item.click()
        await page.waitForTimeout(1000)
        const startSec = nowSec()
        const playBtn = page.getByRole('button', { name: /^Play$/i }).first()
        if (await playBtn.isVisible().catch(() => false)) await playBtn.click()
        await page.waitForTimeout(1200)
        const markerBtn = page.getByRole('button', { name: /\+ Marker/i }).first()
        if (await markerBtn.isVisible().catch(() => false)) await markerBtn.click()
        await page.waitForTimeout(2200)
        return { startSec, endSec: nowSec() }
      })
    }

    if (want('tabs-playback')) {
      await recordClip(browser, tmpDir, 'tabs-playback', async (page, nowSec) => {
        await page.getByTitle('Tabs — Guitar Pro, MusicXML, AlphaTex, and MIDI').click()
        const input = page.locator('input[type="file"][accept*=".atex"]').first()
        await input.setInputFiles({
          name: 'OpenAxe Demo - Midnight Drive.atex',
          mimeType: 'text/plain',
          buffer: Buffer.from(DEMO_SONG_ATEX, 'utf8'),
        })
        const item = page.getByText('Midnight Drive').first()
        await item.waitFor({ state: 'visible', timeout: 15000 })
        await item.click()
        await page
          .locator('.at-surface svg, .at-surface-svg')
          .first()
          .waitFor({ timeout: 30000 })
          .catch(() => {})
        const showFret = page.getByRole('button', { name: 'Show fretboard / keypad', exact: true })
        if (await showFret.isVisible().catch(() => false)) await showFret.click()
        await page.waitForTimeout(800)
        const startSec = nowSec()
        const playBtn = page.getByRole('button', { name: /^Play$/i }).first()
        if (await playBtn.isVisible().catch(() => false)) await playBtn.click()
        await page.waitForTimeout(3800)
        return { startSec, endSec: nowSec() }
      })
    }

    if (want('visuals-live')) {
      await recordClip(browser, tmpDir, 'visuals-live', async (page, nowSec) => {
        await page.getByTitle('Audio-reactive visuals').click()
        await page.getByRole('button', { name: 'Distilled Cube', exact: true }).click()
        await page
          .getByText(/^\d+ fps$/)
          .filter({ visible: true })
          .first()
          .waitFor({ timeout: 30000 })
          .catch(() => {})
        await page.waitForTimeout(800)
        const startSec = nowSec()
        await page.waitForTimeout(4200)
        return { startSec, endSec: nowSec() }
      })
    }
  } finally {
    if (browser) await browser.close()
    stopServer()
    await rm(tmpDir, { recursive: true, force: true })
  }
}

main().catch((err) => {
  console.error(err)
  process.exit(1)
})
