#!/usr/bin/env node
/**
 * Captures high-DPI screenshots of apps/web in the dark theme (full pages and
 * cropped components/modals), driven by src/data/mediaManifest.json. Mockups
 * (group "devices") are taken at iPhone, iPad and Mac sizes into
 * src/assets/devices/, then framed by build-device-mockups.mjs. The sharing
 * cards are not made here: the site draws them at build time (src/lib/og.ts).
 *
 * Uses Playwright from apps/web, sharp from apps/landing, and runs apps/web's
 * Vite dev server locally.
 *
 *   node scripts/capture-screenshots.mjs                           # everything
 *   node scripts/capture-screenshots.mjs --only=hero-rig,effect-eq # specific IDs
 *   node scripts/capture-screenshots.mjs --group=effects,docs      # by manifest group
 *   node scripts/capture-screenshots.mjs --missing                 # only missing files
 *   node scripts/capture-screenshots.mjs --group=devices           # device mockups
 *   node scripts/capture-screenshots.mjs --dry-run                 # print plan only
 *
 * Legacy short aliases (--only=hero,effects,synth,theory,tabs,player,capture,visuals)
 * are also supported.
 */
import { spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import sharp from 'sharp'
import { buildMockups, screenFile } from './build-device-mockups.mjs'
import { DEVICES } from './device-frames.mjs'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const landingDir = path.resolve(__dirname, '..')
const repoRoot = path.resolve(landingDir, '../..')
const manifestPath = path.resolve(landingDir, 'src/data/mediaManifest.json')
const outDir = path.resolve(landingDir, 'src/assets/screenshots')
const exampleModelsDir = path.resolve(repoRoot, 'packages/core/third_party/nam-core/example_models')

const LEGACY_ALIASES = {
  hero: 'hero-rig',
  effects: 'feature-effects',
  synth: 'feature-synth',
  theory: 'feature-theory',
  tabs: 'feature-tabs',
  player: 'feature-player',
  capture: 'feature-capture',
  visuals: 'feature-visuals-cube',
}

const manifest = JSON.parse(await readFile(manifestPath, 'utf8'))
const manifestById = new Map(manifest.shots.map((s) => [s.id, s]))

const argv = process.argv.slice(2)
const DRY_RUN = argv.includes('--dry-run')
const MISSING_ONLY = argv.includes('--missing')

const ONLY_RAW = (() => {
  const arg = argv.find((a) => a.startsWith('--only='))
  if (!arg) return null
  return new Set(
    arg
      .slice('--only='.length)
      .split(',')
      .filter(Boolean)
      .map((name) => LEGACY_ALIASES[name] ?? name),
  )
})()

const GROUPS = (() => {
  const arg = argv.find((a) => a.startsWith('--group='))
  return arg ? new Set(arg.slice('--group='.length).split(',').filter(Boolean)) : null
})()

function computeWantedIds() {
  const wanted = new Set()
  const allIds = manifest.shots.map((s) => s.id)
  for (const id of allIds) {
    if (ONLY_RAW && !ONLY_RAW.has(id)) continue
    if (GROUPS) {
      if (!GROUPS.has(manifestById.get(id).group)) continue
    }
    if (MISSING_ONLY) {
      if (existsSync(path.join(repoRoot, manifestById.get(id).file))) continue
    }
    wanted.add(id)
  }
  return wanted
}

const WANTED = computeWantedIds()
const want = (id) => WANTED.has(id)

/** The app screens that the wanted mockups are made from, e.g. "iphone-rig". */
const WANTED_SCREENS = new Set(
  [...WANTED].flatMap((id) => (manifestById.get(id).device ?? []).map((d) => d.screen)),
)
const wantScreen = (screen) => WANTED_SCREENS.has(screen)

const EFFECT_SHOTS = [
  { id: 'effect-chorus', label: 'Chorus', row: 2, col: 6, alreadyPlaced: true },
  { id: 'effect-compressor', label: 'Comp', row: 1, col: 1, alreadyPlaced: true },
  { id: 'effect-delay', label: 'Delay', row: 1, col: 5, alreadyPlaced: true },
  { id: 'effect-eq', label: 'EQ', row: 1, col: 2, alreadyPlaced: true },
  { id: 'effect-noise-gate', label: 'Gate', row: 2, col: 1, alreadyPlaced: true },
  { id: 'effect-phaser', label: 'Phaser', row: 3, col: 5, alreadyPlaced: true },
  { id: 'effect-reverb', label: 'Reverb', row: 1, col: 7, alreadyPlaced: true },
  { id: 'effect-rotary', label: 'Rotary', row: 3, col: 3, alreadyPlaced: true },
  { id: 'effect-filter', label: 'Filter', row: 3, col: 7, alreadyPlaced: false },
  { id: 'effect-flanger', label: 'Flanger', row: 4, col: 1, alreadyPlaced: false },
  {
    id: 'effect-multiband-compressor',
    label: 'M-Comp',
    row: 4,
    col: 7,
    alreadyPlaced: false,
    // Low enough for the DI sample to show every band being turned down.
    prepare: async (page, dialog) => {
      for (const [band, presses] of [
        ['Low', 5],
        ['Mid', 3],
        ['High', 4],
      ]) {
        await dialog.getByRole('slider', { name: `${band} threshold`, exact: true }).focus()
        for (let i = 0; i < presses; i++) await page.keyboard.press('PageDown')
      }
      await page.evaluate(() => document.activeElement?.blur())
    },
  },
  { id: 'effect-pitch-shifter', label: 'Pitch', row: 4, col: 3, alreadyPlaced: false },
  { id: 'effect-tremolo', label: 'Tremolo', row: 4, col: 5, alreadyPlaced: false },
  { id: 'effect-ring-mod', label: 'Ring Mod', row: 4, col: 8, alreadyPlaced: false },
  { id: 'effect-granular-delay', label: 'Granular Delay', row: 4, col: 9, alreadyPlaced: false },
]

/** Taken last in RIG: some of them change the library or the selected block. */
const RIG_DIALOG_IDS = [
  'doc-copy-to-scenes',
  'doc-metronome',
  'doc-help-menu',
  'doc-shortcuts',
  'doc-search-by-audio',
  'doc-model-details',
]

const RIG_PHASE_IDS = [
  'hero-rig',
  'workflow-grid',
  'feature-effects',
  'feature-synth',
  'feature-p-synth',
  'feature-fm-synth',
  'fm-synth-edit',
  'workflow-presets',
  'workflow-tuner',
  'workflow-midi',
  'rig-inspector',
  'rig-mixer',
  'rig-palette',
  'rig-rails',
  'rig-scene-bar',
  'rig-block-preset-menu',
  'rig-eq-graphic',
  'rig-send-return',
  'synth-factory-patches',
  'feature-looper',
  'looper-library',
  'looper-midi',
  'doc-camera-mapping',
  'tuner-mini-rail',
  'doc-output-dialog',
  'doc-global-mixer',
  'doc-ai-rig-describe',
  'doc-ai-rig-builder',
  'doc-header-perf',
  'doc-amp-inspector',
  'doc-amp-channels',
  'doc-cab-inspector',
  'doc-tone3000',
  'doc-tone3000-library',
  ...RIG_DIALOG_IDS,
  'doc-settings-audio',
  'doc-settings-sound',
  'doc-settings-midi',
  'doc-settings-camera',
  'doc-settings-general',
  'doc-settings-tone3000',
  'doc-settings-storage',
  ...EFFECT_SHOTS.map((e) => e.id),
]

const THEORY_PHASE_IDS = [
  'feature-theory',
  'theory-chords',
  'theory-circle',
  'theory-progressions',
  'theory-ear',
  'theory-sheet',
]
const TABS_PHASE_IDS = [
  'feature-tabs',
  'tabs-fretboard',
  'tabs-practice',
  'tabs-toolbox',
  'tabs-print',
  'tabs-export-video',
]
const PLAYER_PHASE_IDS = ['feature-player', 'player-setlists', 'player-tonelink']
const CAPTURE_PHASE_IDS = ['feature-capture', 'capture-source']
const VISUALS_PHASE_IDS = [
  'feature-visuals-cube',
  'visuals-modulation',
  'visuals-scene-cymatics',
  'visuals-record',
]

const RIG_SCREENS = ['mac-rig', 'iphone-rig']
const THEORY_SCREENS = ['iphone-theory']
const TABS_SCREENS = ['ipad-tabs']
const VISUALS_SCREENS = ['ipad-visuals']
const needs = (ids, screens) => ids.some(want) || screens.some(wantScreen)

// A short demo song for the TABS workspace: sections, chords and a riff.
const DEMO_SONG_ATEX = [
  '\\title "Midnight Drive"',
  '\\artist "OpenAxe Demo"',
  '\\tempo 96',
  '.',
  '\\track "Lead Guitar"',
  '\\staff {score tabs}',
  '\\tuning (E4 B3 G3 D3 A2 E2)',
  '\\section "Intro" (0.6 2.5 2.4).4 {ch "Em"} 0.6.8 2.5.8 (3.6 2.5 0.4).4 {ch "G"} 3.6.8 5.5.8 |',
  '(2.5 2.4 2.3).4 {ch "D"} 0.4.8 2.3.8 (0.5 2.4 2.3).4 {ch "A"} 2.3.8 0.2.8 |',
  '\\section "Verse" 0.6.8 0.6.8 3.6.8 0.6.8 5.6.8 3.6.8 0.6.8 5.5.8 |',
  '7.5.8 5.5.8 7.5.8 5.5.8 (5.4 7.5).4 {ch "C5"} r.4 |',
  '0.6.8 0.6.8 3.6.8 0.6.8 5.6.8 3.6.8 7.5.16 5.5.16 3.5.8 |',
  '(2.5 2.4).2 {ch "E5"} (5.5 5.4).2 {ch "D5"} |',
  '\\section "Chorus" (3.6 2.5 0.4 0.3).2 {ch "G"} (2.5 2.4 2.3 0.2).2 {ch "D"} |',
  '(0.6 2.5 2.4 0.3).2 {ch "Em"} (3.5 2.4 0.3 1.2).2 {ch "C"} |',
  '12.2.8 15.2.8 12.1.4 14.2.8 12.2.8 14.3.4 |',
  '12.3.4 14.3.8 12.3.8 (14.4 14.3).2 {ch "E5"} |',
].join('\n')

const WEB_PORT = 5179
const WEB_URL = `http://127.0.0.1:${WEB_PORT}`
const VIEWPORT = { width: 1440, height: 900 }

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
    } catch {
      // keep polling
    }
    await new Promise((r) => setTimeout(r, 350))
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
    {
      cwd: repoRoot,
      stdio: ['ignore', 'pipe', 'pipe'],
      detached: true,
    },
  )

  let logs = ''
  child.stdout?.on('data', (chunk) => {
    logs += chunk.toString()
  })
  child.stderr?.on('data', (chunk) => {
    logs += chunk.toString()
  })

  try {
    await waitForServer(WEB_URL)
  } catch (err) {
    try {
      process.kill(-child.pid, 'SIGTERM')
    } catch {}
    throw new Error(`${err.message}\n${logs}`)
  }

  return () => {
    try {
      process.kill(-child.pid, 'SIGTERM')
    } catch {}
  }
}

async function encodePngToWebp(pngBuffer, quality = 90) {
  return sharp(pngBuffer).webp({ quality, effort: 5 }).toBuffer()
}

async function setFinish(page, finish) {
  const targetChecked = finish === 'light'
  const toggle = page.getByRole('switch', { name: 'Theme' })
  if (!(await toggle.isVisible().catch(() => false))) return
  const current = (await toggle.getAttribute('aria-checked')) === 'true'
  if (current !== targetChecked) {
    await toggle.click()
  }
  await page.waitForFunction(
    (expected) => document.documentElement.dataset.theme === expected,
    finish,
  )
  await page.waitForTimeout(220)
}

async function addBlockAt(page, row, col, menuName) {
  await page
    .getByRole('button', { name: `Add a block at row ${row}, column ${col}`, exact: true })
    .click()
  await page.getByRole('menuitem', { name: menuName, exact: true }).click()
  // Placing a block that loads a model opens the TONE3000 catalog. The dialog is
  // loaded on demand, so wait for it: checking at once would miss it.
  if (!['Pedal', 'Amp', 'Amp/Cab', 'Cab'].includes(menuName)) return
  const catalog = page.getByRole('dialog', { name: 'Tone3000 catalog' })
  await catalog.waitFor({ state: 'visible', timeout: 10_000 })
  await catalog.getByRole('button', { name: 'Close', exact: true }).click()
  await catalog.waitFor({ state: 'hidden' })
}

async function waitForMiniTunerSignal(page) {
  await page
    .waitForFunction(
      () => {
        const btn = document.querySelector('button[aria-label="Open tuner"]')
        return btn && /\d+\.\d+\s*Hz/.test(btn.textContent || '')
      },
      undefined,
      { timeout: 4000 },
    )
    .catch(() => {})
}

async function writeWebp(pngBuffer, baseName) {
  const webp = await encodePngToWebp(pngBuffer, 90)
  const target = path.join(outDir, `${baseName}.webp`)
  await writeFile(target, webp)
  console.log(
    `[capture] wrote ${path.relative(repoRoot, target)} (${(webp.length / 1024).toFixed(1)} KB)`,
  )
}

async function capturePageShot(page, baseName, settleMs = 180) {
  await setFinish(page, 'dark')
  await waitForMiniTunerSignal(page)
  await page.waitForTimeout(settleMs)
  const png = await page.screenshot({ type: 'png' })
  await writeWebp(png, baseName)
}

/**
 * Capture a specific DOM element (component or dialog) with optional padding
 * around its bounding box so rounded corners and drop shadows stay intact.
 * Accepts either a CSS selector string or a Playwright Locator.
 */
async function captureElementShot(page, baseName, selectorOrLocator, padding = 16, settleMs = 200) {
  await page.waitForTimeout(settleMs)
  const locator =
    typeof selectorOrLocator === 'string'
      ? page.locator(selectorOrLocator).first()
      : selectorOrLocator.first()
  await locator.waitFor({ state: 'visible', timeout: 10000 })
  const box = await locator.boundingBox()
  if (!box || box.width <= 0 || box.height <= 0) {
    throw new Error(`Unable to measure bounding box for ${baseName}`)
  }
  const clip = {
    x: Math.max(0, Math.floor(box.x - padding)),
    y: Math.max(0, Math.floor(box.y - padding)),
    width: Math.min(VIEWPORT.width, Math.ceil(box.width + padding * 2)),
    height: Math.min(VIEWPORT.height, Math.ceil(box.height + padding * 2)),
  }
  clip.width = Math.min(clip.width, VIEWPORT.width - clip.x)
  clip.height = Math.min(clip.height, VIEWPORT.height - clip.y)
  const png = await page.screenshot({ type: 'png', clip })
  await writeWebp(png, baseName)
}

async function captureModalShot(
  page,
  baseName,
  openFn,
  closeFn,
  { settleMs = 240, cropTarget = null, padding = 16 } = {},
) {
  await setFinish(page, 'dark')
  await openFn()
  if (cropTarget) {
    await captureElementShot(page, baseName, cropTarget, padding, settleMs)
  } else {
    await page.waitForTimeout(settleMs)
    const png = await page.screenshot({ type: 'png' })
    await writeWebp(png, baseName)
  }
  await closeFn()
}

/** Select a block on the grid and capture its details dialog. */
async function captureBlockDetails(
  page,
  blockLabel,
  baseName,
  { buttonName = 'Effect Details', crop = false, settleMs = 600, prepare = null } = {},
) {
  await page
    .getByRole('button', {
      name: `${blockLabel} block - click or Enter to edit, arrow keys to move`,
    })
    .click()
  const dialog = page.getByRole('dialog', { name: `${blockLabel} Details` })
  await captureModalShot(
    page,
    baseName,
    async () => {
      await page.getByRole('button', { name: buttonName, exact: true }).click()
      await dialog.waitFor({ state: 'visible' })
      await prepare?.(page, dialog)
    },
    async () => {
      await page.keyboard.press('Escape')
      await dialog.waitFor({ state: 'hidden' })
    },
    { settleMs, cropTarget: crop ? dialog : null, padding: 16 },
  )
}

/** A short synthetic backing track (two chords on a pulse) so PLAYER has a waveform. */
function demoBackingTrackWav(seconds = 24, rate = 44100) {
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
  const chords = [
    [82.41, 123.47, 164.81],
    [98.0, 146.83, 196.0],
  ]
  for (let i = 0; i < n; i++) {
    const t = i / rate
    const beat = t * 1.6
    const chord = chords[Math.floor(beat / 4) % 2]
    const env = Math.exp(-3 * (beat % 1))
    let v = 0
    for (const f of chord) v += Math.sin(2 * Math.PI * f * t) + 0.3 * Math.sin(4 * Math.PI * f * t)
    v = (v / 4) * (0.35 + 0.65 * env)
    data.writeInt16LE(Math.round(Math.max(-1, Math.min(1, v)) * 22000), 44 + i * 2)
  }
  return data
}

/**
 * The current view as `device` shows it, for a mockup. The page keeps its state
 * (rig, song, scene) and is only resized: device metrics, touch and the safe
 * areas are emulated, so the app leaves room for the camera cutout and the
 * home indicator that the frame draws.
 */
async function captureDeviceScreen(page, screen, settleMs = 900, prepare = null) {
  const device = DEVICES[screen.split('-')[0]]
  const { width, height, scale, touch, insets } = device.viewport
  await setFinish(page, 'dark')
  // The version would date the picture at the next release.
  const showVersion = (visible) =>
    page.evaluate(
      (visibility) => {
        for (const el of document.querySelectorAll('header *'))
          if (!el.children.length && /^v\d+\.\d+\.\d+$/.test(el.textContent ?? ''))
            el.style.visibility = visibility
      },
      visible ? '' : 'hidden',
    )
  const cdp = await page.context().newCDPSession(page)
  await page.setViewportSize({ width, height })
  await cdp.send('Emulation.setDeviceMetricsOverride', {
    width,
    height,
    deviceScaleFactor: scale,
    mobile: touch,
  })
  await cdp.send('Emulation.setTouchEmulationEnabled', { enabled: touch, maxTouchPoints: 5 })
  await cdp.send('Emulation.setSafeAreaInsetsOverride', { insets })
  await page.mouse.move(0, 0)
  await page.waitForTimeout(settleMs)
  const undo = await prepare?.()
  await page.waitForTimeout(500)
  await showVersion(false)
  // Page.captureScreenshot rather than page.screenshot(), which resets the scale.
  const { data } = await cdp.send('Page.captureScreenshot', { format: 'png' })
  const png = Buffer.from(data, 'base64')
  const meta = await sharp(png).metadata()
  if (meta.width !== width * scale || meta.height !== height * scale)
    throw new Error(
      `${screen} is ${meta.width}x${meta.height}, expected ${width * scale}x${height * scale}`,
    )
  const target = screenFile(screen)
  await mkdir(path.dirname(target), { recursive: true })
  await writeFile(target, await encodePngToWebp(png, 92))
  console.log(`[capture] wrote ${path.relative(repoRoot, target)}`)

  await cdp.send('Emulation.setSafeAreaInsetsOverride', { insets: {} })
  await cdp.send('Emulation.setTouchEmulationEnabled', { enabled: false })
  await cdp.send('Emulation.clearDeviceMetricsOverride')
  await cdp.detach()
  await page.setViewportSize(VIEWPORT)
  await showVersion(true)
  await undo?.()
  await page.waitForTimeout(500)
}

/** Captures the wanted screens of one view. */
async function captureScreens(page, screens, settleMs, prepare) {
  for (const screen of screens.filter(wantScreen))
    await captureDeviceScreen(page, screen, settleMs, prepare)
}

async function main() {
  if (WANTED.size === 0) {
    console.log('[capture] No shots matched the given filters.')
    return
  }

  if (DRY_RUN) {
    console.log(`[capture] Dry run — ${WANTED.size} shot(s) planned:`)
    for (const id of WANTED) {
      const entry = manifestById.get(id)
      const desc = `${entry.scope.padEnd(9)} [${entry.group}] -> ${entry.file}`
      console.log(`  - ${id.padEnd(22)} ${desc}`)
    }
    return
  }

  await mkdir(outDir, { recursive: true })
  const chromium = await loadPlaywright()
  const stopServer = await startWebServer()
  let browser

  try {
    browser = await chromium.launch({
      headless: process.env.CAPTURE_HEADED !== '1',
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

    const context = await browser.newContext({
      viewport: VIEWPORT,
      deviceScaleFactor: 2,
      permissions: ['midi', 'microphone'],
    })

    const page = await context.newPage()

    // Provide a virtual MIDI controller so headless Chromium displays the real
    // connected MIDI Learn mapping UI rather than a headless permission error.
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

    // Prevent external release check banner ("New version available") during capture
    await page.route('**/releases-data.json', (route) => route.abort())

    await page.goto(WEB_URL, { waitUntil: 'domcontentloaded' })
    const keepFactorySetup = want('doc-factory-setup')
    const resetApp = async (keepSetup) => {
      await page.evaluate(async (skipDismiss) => {
        localStorage.clear()
        if (!skipDismiss) {
          localStorage.setItem('openaxe:factory-setup-dismissed', '1')
        }
        localStorage.setItem(
          'openaxe:onboarding-progress',
          JSON.stringify({
            version: 1,
            welcomeCompleted: true,
            completedTours: {},
            seenViewHints: { theory: true, tabs: true, player: true, visuals: true, capture: true },
          }),
        )
        const dbs = await indexedDB.databases()
        await Promise.all(
          dbs
            .filter((db) => !!db.name)
            .map(
              (db) =>
                new Promise((resolve) => {
                  const req = indexedDB.deleteDatabase(db.name)
                  req.onsuccess = req.onerror = req.onblocked = () => resolve(undefined)
                }),
            ),
        )
      }, keepSetup)
      await page.reload({ waitUntil: 'networkidle' })
    }
    await resetApp(keepFactorySetup)

    const onboardingClose = page.getByRole('button', { name: "Let's go" })
    if (await onboardingClose.isVisible().catch(() => false)) {
      await onboardingClose.click()
    }

    // Optional PowerGate shot before powering on
    const powerDialog = page.getByRole('dialog', { name: 'Power on' })
    await powerDialog.waitFor({ state: 'visible', timeout: 15000 })
    if (want('doc-power-gate')) {
      await captureElementShot(
        page,
        'doc-power-gate',
        '[role="dialog"][aria-label="Power on"]',
        16,
        250,
      )
    }

    // Power on via PowerGate
    const powerOnFromGate = async () => {
      await powerDialog.getByRole('button', { name: 'Power on' }).click()
      await page
        .getByRole('button', { name: 'Power off' })
        .waitFor({ state: 'visible', timeout: 30000 })
      await page.waitForTimeout(350)
    }
    await powerOnFromGate()

    // Optional FactorySetupDialog shot ("GET STARTED") right after powering on
    const factoryDialog = page.getByRole('dialog', { name: 'GET STARTED' })
    if (await factoryDialog.isVisible({ timeout: 2500 }).catch(() => false)) {
      if (want('doc-factory-setup')) {
        await captureElementShot(page, 'doc-factory-setup', factoryDialog, 16, 250)
      }
      // The dialog only closes on a choice, and "Start empty" would clear the demo
      // rig the later shots build on, so start again with setup dismissed.
      await resetApp(false)
      await powerDialog.waitFor({ state: 'visible', timeout: 15000 })
      await powerOnFromGate()
    }

    // Start built-in DI guitar sample audition so meters & tuner show live signal
    await page.getByRole('button', { name: 'INPUT', exact: true }).click()
    const inputDialog = page.getByRole('dialog', { name: 'Input' })
    await inputDialog.waitFor({ state: 'visible' })
    await inputDialog.getByLabel('DI Sample').click()
    await page.getByRole('option', { name: /Neck Pickup Solo/ }).click()
    await inputDialog.getByRole('button', { name: 'Play', exact: true }).click()
    await page.waitForTimeout(300)
    if (want('doc-input-dialog')) {
      await captureElementShot(
        page,
        'doc-input-dialog',
        '[role="dialog"][aria-label="Input"]',
        16,
        200,
      )
    }
    await inputDialog.getByRole('button', { name: 'Close', exact: true }).click()
    await inputDialog.waitFor({ state: 'hidden' })

    if (needs(RIG_PHASE_IDS, RIG_SCREENS)) await captureRigShots(page)
    if (needs(THEORY_PHASE_IDS, THEORY_SCREENS)) await captureTheory(page)
    if (needs(TABS_PHASE_IDS, TABS_SCREENS)) await captureTabs(page)
    if (PLAYER_PHASE_IDS.some(want)) await capturePlayer(page)
    if (CAPTURE_PHASE_IDS.some(want)) await captureCapture(page)
    if (needs(VISUALS_PHASE_IDS, VISUALS_SCREENS)) await captureVisuals(page)
  } finally {
    if (browser) await browser.close()
    stopServer()
  }

  const mockups = manifest.shots.filter((shot) => shot.device && want(shot.id))
  if (mockups.length > 0) await buildMockups(mockups)
}

/** The RIG view shots (hero, workflow, docs components, settings, and all 12 effects). */
/** A Looper at the end of row 1, with a two-bar loop of the DI sample and a library. */
async function captureLooperShots(page) {
  if (!['feature-looper', 'looper-library', 'looper-midi'].some(want)) return
  await setFinish(page, 'dark')
  await addBlockAt(page, 1, 9, 'Looper')
  await page.getByRole('button', { name: /^Looper block/ }).click()
  const looper = page.getByRole('group', { name: 'Looper' })
  const press = (name) => looper.getByRole('button', { name, exact: true }).click()
  await page.getByRole('button', { name: 'Sync the loop to the tempo' }).click()
  await press('Record')
  await page.getByRole('button', { name: /^Looper block, recording/ }).waitFor({ timeout: 10000 })
  await page.waitForTimeout(3400)
  await press('Play')
  await page.getByRole('button', { name: /^Looper block, playing/ }).waitFor({ timeout: 10000 })

  const details = page.getByRole('dialog', { name: 'Looper Details' })
  await page.getByRole('button', { name: 'Looper Details', exact: true }).click()
  await details.waitFor({ state: 'visible' })
  for (const name of ['Verse Riff', 'Chorus Chords']) {
    await details.getByRole('button', { name: 'Save Loop', exact: true }).click()
    await details.getByRole('textbox').last().fill(name)
    await details.getByRole('button', { name: 'Save', exact: true }).click()
    await details.getByRole('button', { name: `Load ${name}`, exact: true }).waitFor()
  }
  await details.getByRole('combobox', { name: 'Loop that opens with this preset' }).click()
  await page.getByRole('option', { name: 'Verse Riff', exact: true }).click()
  if (want('looper-library')) {
    await details.locator('[data-tour="looper-library"]').scrollIntoViewIfNeeded()
    // The panel alone, once the notices about the saves are gone.
    await page
      .getByText(/^Saved loop “/)
      .first()
      .waitFor({ state: 'hidden', timeout: 15000 })
    await captureElementShot(page, 'looper-library', details.locator(':scope > *').last(), 16, 300)
  }
  await page.keyboard.press('Escape')
  await details.waitFor({ state: 'hidden' })
  if (want('feature-looper')) await capturePageShot(page, 'feature-looper', 900)

  if (want('looper-midi')) {
    const midiDialog = page.getByRole('dialog', { name: 'MIDI CONTROL' })
    await page.getByRole('button', { name: 'MIDI', exact: true }).click()
    await midiDialog.waitFor({ state: 'visible' })
    const enable = midiDialog.getByRole('button', { name: 'Enable MIDI', exact: true })
    if (await enable.isVisible().catch(() => false)) await enable.click()
    const section = midiDialog.locator('[data-tour="midi-looper"]')
    await section.scrollIntoViewIfNeeded()
    await captureElementShot(page, 'looper-midi', section, 12, 250)
    await midiDialog.getByRole('button', { name: 'Close', exact: true }).click()
    await midiDialog.waitFor({ state: 'hidden' })
  }
}

/** The selected Amp with a model on channels A and B: scene 1 is on B, the rest on A. */
async function captureAmpChannels(page) {
  await setFinish(page, 'dark')
  const inspector = page.locator('[data-tour="block-inspector"]')
  const letter = (name) => inspector.getByRole('button', { name: new RegExp(`^Channel ${name},`) })
  const load = async (example, name) => {
    await inspector.getByTestId('asset-file-input').setInputFiles({
      name,
      mimeType: 'application/json',
      buffer: await readFile(path.join(exampleModelsDir, example)),
    })
    await inspector.getByText(name, { exact: true }).waitFor({ timeout: 15000 })
  }
  await load('wavenet.nam', 'Clean.nam')
  await letter('B').click()
  await load('lstm.nam', 'Lead.nam')
  if (want('doc-amp-inspector')) {
    // Without the notice that B starts as a copy.
    await page.getByText(/starts as a copy of/).waitFor({ state: 'hidden', timeout: 15000 })
    await captureElementShot(page, 'doc-amp-inspector', inspector, 16, 200)
  }
  if (want('doc-amp-channels')) {
    await inspector.getByRole('button', { name: 'Model Details', exact: true }).click()
    const details = page.getByRole('dialog', { name: 'Model Details' })
    await captureElementShot(
      page,
      'doc-amp-channels',
      details.locator('[data-tour="channel-list"]'),
      16,
      300,
    )
    await details.getByRole('button', { name: 'Close', exact: true }).first().click()
    await details.waitFor({ state: 'hidden' })
  }
}

async function captureRigShots(page) {
  // Enrich the second starter preset, Tone Shaper (row 1: Comp col 1, EQ col 2), into a
  // realistic studio rig:
  // Row 1: Comp (1,1) -> EQ (1,2) -> Mixer (1,3) -> Delay (1,5) -> Reverb (1,7)
  // Row 2: Gate (2,1) -> Pedal (2,2) -> Amp (2,4) -> Cab (2,5) -> Chorus (2,6)
  await page.getByRole('button', { name: 'Next preset', exact: true }).click()
  await page.getByRole('button', { name: '1 Flat', exact: true }).waitFor({ state: 'visible' })
  await addBlockAt(page, 1, 3, 'Mixer')
  await addBlockAt(page, 1, 5, 'Delay')
  await addBlockAt(page, 1, 7, 'Reverb')
  await addBlockAt(page, 2, 1, 'Gate')
  await addBlockAt(page, 2, 2, 'Pedal')
  await addBlockAt(page, 2, 4, 'Amp')
  await addBlockAt(page, 2, 5, 'Cab')
  await addBlockAt(page, 2, 6, 'Chorus')

  // Click Delay block so the BlockInspector is rich with knobs and model selectors
  await page
    .getByRole('button', { name: 'Delay block - click or Enter to edit, arrow keys to move' })
    .click()
  await page.waitForTimeout(250)

  // 1. Hero captures (full studio rig + Delay inspector + live meters)
  if (want('hero-rig')) await capturePageShot(page, 'hero-rig', 250)
  await captureScreens(page, RIG_SCREENS)

  // Cropped BlockInspector & RIG chrome component shots
  if (want('rig-inspector')) {
    await setFinish(page, 'dark')
    await captureElementShot(page, 'rig-inspector', '[data-tour="block-inspector"]', 16, 200)
  }
  if (want('rig-block-preset-menu')) {
    await setFinish(page, 'dark')
    const delayDialog = page.getByRole('dialog', { name: 'Delay Details' })
    await page.getByRole('button', { name: 'Effect Details', exact: true }).click()
    await delayDialog.waitFor({ state: 'visible' })
    await delayDialog.locator('[data-tour="block-preset-bar"] [role="combobox"]').first().click()
    await captureElementShot(page, 'rig-block-preset-menu', delayDialog, 16, 250)
    await page.keyboard.press('Escape')
    await page.keyboard.press('Escape')
    await delayDialog.waitFor({ state: 'hidden' }).catch(() => {})
  }
  if (want('doc-camera-mapping')) {
    await setFinish(page, 'dark')
    const knob = page.locator('[data-tour="block-inspector"] [role="slider"]').first()
    await knob.click({ button: 'right' })
    await page.getByRole('menuitem', { name: /control with camera/i }).click()
    const camModal = page.getByRole('dialog', { name: /^CAMERA CONTROL/i })
    await camModal.waitFor({ state: 'visible', timeout: 10000 })
    await captureElementShot(page, 'doc-camera-mapping', camModal, 16, 220)
    await page.keyboard.press('Escape')
    await camModal.waitFor({ state: 'hidden' })
  }
  if (want('rig-send-return')) {
    await addBlockAt(page, 4, 8, 'Send')
    await page
      .getByRole('button', { name: 'Send block - click or Enter to edit, arrow keys to move' })
      .click()
    await setFinish(page, 'dark')
    await captureElementShot(page, 'rig-send-return', '[data-tour="block-inspector"]', 16, 220)
    // Take the Send off again, or it sits unconnected in the later grid shots.
    await page.keyboard.press('ControlOrMeta+z')
    await page
      .getByRole('button', { name: 'Add a block at row 4, column 8', exact: true })
      .waitFor({ state: 'visible' })
  }
  if (want('rig-eq-graphic')) {
    await page
      .getByRole('button', { name: 'EQ block - click or Enter to edit, arrow keys to move' })
      .click()
    const eqDialog = page.getByRole('dialog', { name: 'EQ Details' })
    await page.getByRole('button', { name: 'Effect Details', exact: true }).click()
    await eqDialog.waitFor({ state: 'visible' })
    const setMode = async (mode) => {
      await eqDialog.getByRole('combobox', { name: 'Mode', exact: true }).click()
      await page.getByRole('option', { name: mode, exact: true }).click()
    }
    await setMode('Graphic')
    await captureElementShot(page, 'rig-eq-graphic', eqDialog, 16, 350)
    // The later EQ shots show the parametric bands.
    await setMode('Parametric')
    await page.keyboard.press('Escape')
    await eqDialog.waitFor({ state: 'hidden' })
  }
  if (want('rig-palette')) {
    await setFinish(page, 'dark')
    await captureElementShot(page, 'rig-palette', '[data-tour="block-palette"]', 12, 180)
  }
  if (want('rig-rails')) {
    await setFinish(page, 'dark')
    await captureElementShot(page, 'rig-rails', '[data-tour="rail-output"]', 12, 180)
  }
  if (want('rig-scene-bar')) {
    await setFinish(page, 'dark')
    await captureElementShot(page, 'rig-scene-bar', '[data-tour="scene-bar"]', 8, 180)
  }
  if (want('tuner-mini-rail')) {
    await setFinish(page, 'dark')
    await waitForMiniTunerSignal(page)
    await captureElementShot(page, 'tuner-mini-rail', '[data-tour="rail-input"]', 12, 200)
  }
  if (want('doc-output-dialog')) {
    const outputDialog = page.getByRole('dialog', { name: 'Output' })
    await captureModalShot(
      page,
      'doc-output-dialog',
      async () => {
        await page.getByRole('button', { name: 'OUTPUT', exact: true }).click()
        await outputDialog.waitFor({ state: 'visible' })
      },
      async () => {
        await outputDialog.getByRole('button', { name: 'Close', exact: true }).click()
        await outputDialog.waitFor({ state: 'hidden' })
      },
      { settleMs: 220, cropTarget: outputDialog, padding: 16 },
    )
  }

  // Global Mixer, with the rig meter showing the DI sample
  if (want('doc-global-mixer')) {
    const mixerDialog = page.getByRole('dialog', { name: 'GLOBAL MIXER' })
    await captureModalShot(
      page,
      'doc-global-mixer',
      async () => {
        await page.getByRole('button', { name: 'Global Mixer', exact: true }).click()
        await mixerDialog.waitFor({ state: 'visible' })
      },
      async () => {
        await mixerDialog.getByRole('button', { name: 'Close', exact: true }).click()
        await mixerDialog.waitFor({ state: 'hidden' })
      },
      { settleMs: 350, cropTarget: mixerDialog, padding: 16 },
    )
  }

  // AI rig builder, with a rig from a stand-in for the model
  if (want('doc-ai-rig-builder') || want('doc-ai-rig-describe')) {
    await page.evaluate(() => {
      globalThis.__openAxeAiTestBackend = {
        kind: 'webllm',
        async ensureLoaded() {},
        async isCached() {
          return true
        },
        async generate() {
          return {
            warnings: [],
            blueprint: {
              name: 'Three-Way Bass',
              notes: 'A clean path for the low end, with two dirty paths on top.',
              paths: [{ name: 'Clean' }, { name: 'Darkglass + Ampeg' }, { name: 'Overdrive' }],
              blocks: [
                { id: 'gate', kind: 'noise-gate', preset: 'bass' },
                { id: 'eq', kind: 'eq', path: 1 },
                { id: 'comp', kind: 'compressor', path: 1, preset: 'bass-leveler' },
                { id: 'dg', kind: 'pedal', path: 2, assetQuery: 'Darkglass bass preamp' },
                { id: 'ampeg', kind: 'amp-cab', path: 2, assetQuery: 'Ampeg bass amp' },
                { id: 'mt', kind: 'pedal', path: 3, assetQuery: 'Boss SD-1' },
              ],
              scenes: [
                { name: 'Full', on: ['gate', 'eq', 'comp', 'dg', 'ampeg', 'mt'] },
                { name: 'Clean', on: ['gate', 'eq', 'comp'], paths: [1] },
              ],
            },
          }
        },
      }
    })
    const aiDialog = page.getByRole('dialog', { name: 'AI RIG BUILDER' })
    if (want('doc-ai-rig-describe')) {
      await captureModalShot(
        page,
        'doc-ai-rig-describe',
        async () => {
          await page.getByRole('button', { name: 'AI RIG', exact: true }).click()
          await aiDialog.getByRole('button', { name: 'Bass in 3 paths' }).click()
        },
        async () => {
          await aiDialog.getByRole('button', { name: 'Close', exact: true }).click()
          await aiDialog.waitFor({ state: 'hidden' })
        },
        { settleMs: 600, cropTarget: aiDialog.locator('> div'), padding: 16 },
      )
    }
  }
  if (want('doc-ai-rig-builder')) {
    const aiDialog = page.getByRole('dialog', { name: 'AI RIG BUILDER' })
    await captureModalShot(
      page,
      'doc-ai-rig-builder',
      async () => {
        await page.getByRole('button', { name: 'AI RIG', exact: true }).click()
        await aiDialog.getByRole('button', { name: 'Bass in 3 paths' }).click()
        await aiDialog.getByRole('button', { name: 'Generate rig' }).click()
        await aiDialog.getByRole('group', { name: 'Generated rig' }).waitFor({ state: 'visible' })
        // Answered no, nothing is searched. The starter rig has a match for this pedal.
        const no = aiDialog.getByRole('button', { name: 'No, I’ll search' })
        if (await no.isVisible()) await no.click()
        await aiDialog.getByRole('button', { name: /^Pedal, Boss SD-1/ }).click()
      },
      async () => {
        await aiDialog.getByRole('button', { name: 'Close', exact: true }).click()
        await aiDialog.waitFor({ state: 'hidden' })
      },
      { settleMs: 600, cropTarget: aiDialog.locator('> div'), padding: 16 },
    )
  }

  // Cab block inspector
  if (want('doc-cab-inspector')) {
    await page
      .getByRole('button', { name: 'Cab block - click or Enter to edit, arrow keys to move' })
      .click()
    await setFinish(page, 'dark')
    await captureElementShot(page, 'doc-cab-inspector', '[data-tour="block-inspector"]', 16, 220)
  }

  // Amp block inspector + Tone3000 catalog & library dialogs
  if (
    ['doc-amp-inspector', 'doc-amp-channels', 'doc-tone3000', 'doc-tone3000-library'].some(want)
  ) {
    await page
      .getByRole('button', { name: 'Amp block - click or Enter to edit, arrow keys to move' })
      .click()
    await page.waitForTimeout(220)
    if (want('doc-amp-inspector') || want('doc-amp-channels')) await captureAmpChannels(page)
    if (want('doc-tone3000') || want('doc-tone3000-library')) {
      const catalog = page.getByRole('dialog', { name: 'Tone3000 catalog' })
      await setFinish(page, 'dark')
      await page
        .locator('[data-tour="block-inspector"] button[title^="Browse Tone3000"]')
        .first()
        .click()
      await catalog.waitFor({ state: 'visible', timeout: 10000 })
      // Without the notice that channel B starts as a copy, which covers the footer.
      await page.getByText(/starts as a copy of/).waitFor({ state: 'hidden', timeout: 15000 })
      if (want('doc-tone3000')) {
        // The shelves show placeholders until TONE3000 answers.
        await catalog
          .locator('[aria-busy="true"]')
          .first()
          .waitFor({ state: 'hidden', timeout: 30000 })
        await captureElementShot(page, 'doc-tone3000', catalog, 16, 600)
      }
      if (want('doc-tone3000-library')) {
        const libTab = catalog.getByRole('tab', { name: /^LIBRARY\b/i }).first()
        if (await libTab.isVisible().catch(() => false)) {
          await libTab.click()
        } else {
          await catalog
            .getByRole('button', { name: /^LIBRARY\b/i })
            .first()
            .click()
        }
        await captureElementShot(page, 'doc-tone3000-library', catalog, 16, 300)
      }
      await catalog.getByRole('button', { name: 'Close', exact: true }).click()
      await catalog.waitFor({ state: 'hidden' })
    }
  }

  // Mixer Details console
  if (want('rig-mixer')) {
    await captureBlockDetails(page, 'Mixer', 'rig-mixer', {
      buttonName: 'Mixer Details',
      crop: true,
      settleMs: 350,
    })
  }

  // 2. Workflow Tab 1: Modular 4x10 parallel routing — add Synth, Rotary & Phaser on row 3
  await addBlockAt(page, 3, 1, 'Synth')
  await addBlockAt(page, 3, 3, 'Rotary')
  await addBlockAt(page, 3, 5, 'Phaser')
  await page
    .getByRole('button', { name: 'Reverb block - click or Enter to edit, arrow keys to move' })
    .click()
  await page.waitForTimeout(250)
  if (want('workflow-grid')) await capturePageShot(page, 'workflow-grid', 250)

  // Block details for the feature pages: EQ and Synth
  if (want('feature-effects'))
    await captureBlockDetails(page, 'EQ', 'feature-effects', { settleMs: 800 })
  if (want('feature-synth'))
    await captureBlockDetails(page, 'Synth', 'feature-synth', { settleMs: 800 })
  if (want('feature-p-synth')) {
    await addBlockAt(page, 4, 1, 'P-Synth')
    await captureBlockDetails(page, 'P-Synth', 'feature-p-synth', { settleMs: 800 })
  }
  if (want('feature-fm-synth') || want('fm-synth-edit')) {
    await addBlockAt(page, 4, 2, 'FM Synth')
    if (want('feature-fm-synth'))
      await captureBlockDetails(page, 'FM Synth', 'feature-fm-synth', { settleMs: 800 })
    if (want('fm-synth-edit')) {
      await page.getByRole('button', { name: /^FM Synth block - click/ }).click()
      await page.getByRole('button', { name: 'Effect Details', exact: true }).click()
      const fmDialog = page.getByRole('dialog', { name: 'FM Synth Details' })
      await fmDialog.getByRole('tab', { name: 'Edit' }).click()
      await captureElementShot(page, 'fm-synth-edit', fmDialog, 16, 300)
      await page.keyboard.press('Escape')
    }
  }
  if (want('synth-factory-patches')) {
    await page
      .getByRole('button', {
        name: 'Synth block - click or Enter to edit, arrow keys to move',
        exact: true,
      })
      .click()
    const synthDialog = page.getByRole('dialog', { name: 'Synth Details' })
    await page.getByRole('button', { name: 'Effect Details', exact: true }).click()
    await synthDialog.waitFor({ state: 'visible' })
    await synthDialog.getByRole('combobox', { name: 'Block preset' }).first().click()
    await captureElementShot(page, 'synth-factory-patches', synthDialog, 16, 300)
    await page.keyboard.press('Escape')
    await page.keyboard.press('Escape')
    await synthDialog.waitFor({ state: 'hidden' }).catch(() => {})
  }

  // Individual cropped effect details for docs/effects/*.mdx
  for (const eff of EFFECT_SHOTS) {
    if (!want(eff.id)) continue
    if (!eff.alreadyPlaced) {
      await addBlockAt(page, eff.row, eff.col, eff.label)
    }
    await captureBlockDetails(page, eff.label, eff.id, {
      crop: true,
      prepare: eff.prepare,
      settleMs: ['EQ', 'M-Comp'].includes(eff.label) ? 750 : 400,
    })
  }

  // 3. Workflow Tab 2: Presets & Scenes
  if (want('workflow-presets')) {
    await setFinish(page, 'dark')
    await page.getByRole('button', { name: 'PRESETS', exact: true }).click()
    const presetDialog = page.getByRole('dialog', { name: 'PRESETS' })
    await presetDialog.waitFor({ state: 'visible' })
    await presetDialog.getByRole('button', { name: 'Save Current', exact: true }).click()
    const naming = page.getByRole('dialog', { name: 'Save preset' })
    await naming.getByRole('textbox', { name: 'Preset name' }).fill('Studio Twin Parallel')
    await naming.getByRole('button', { name: 'SAVE' }).click()
    await presetDialog.getByText('Studio Twin Parallel').waitFor({ state: 'visible' })
    await presetDialog.getByRole('button', { name: 'Close', exact: true }).click()
    await presetDialog.waitFor({ state: 'hidden' })
    await page.waitForTimeout(4500)

    await captureModalShot(
      page,
      'workflow-presets',
      async () => {
        await page.getByRole('button', { name: 'PRESETS', exact: true }).click()
        await presetDialog.waitFor({ state: 'visible' })
      },
      async () => {
        await presetDialog.getByRole('button', { name: 'Close', exact: true }).click()
        await presetDialog.waitFor({ state: 'hidden' })
      },
      { settleMs: 200 },
    )
  }

  // 4. Workflow Tab 3: Chromatic Tuner
  if (want('workflow-tuner')) {
    const tunerDialog = page.getByRole('dialog', { name: 'Tuner' })
    // The DI sample never holds a note for long, so feed the tuner a steady open A
    // string (110 Hz) while the shot is taken: the needle then sits in tune.
    await page.evaluate(() => {
      const proto = AnalyserNode.prototype
      const original = proto.getFloatTimeDomainData
      proto.getFloatTimeDomainData = function (out) {
        const w = (2 * Math.PI * 110) / this.context.sampleRate
        for (let i = 0; i < out.length; i++) {
          out[i] = 0.3 * Math.sin(w * i) + 0.12 * Math.sin(2 * w * i) + 0.06 * Math.sin(3 * w * i)
        }
      }
      window.__restoreAnalyser = () => {
        proto.getFloatTimeDomainData = original
      }
    })
    await setFinish(page, 'dark')
    await page.getByRole('button', { name: 'Open tuner', exact: true }).click()
    await tunerDialog.waitFor({ state: 'visible' })
    await tunerDialog.getByText(/^110\.\d+ Hz$|^109\.9\d* Hz$/).waitFor({ timeout: 5000 })
    await page.waitForTimeout(600)
    const png = await page.screenshot({ type: 'png' })
    await page.evaluate(() => window.__restoreAnalyser())
    await writeWebp(png, 'workflow-tuner')
    await tunerDialog.getByRole('button', { name: 'Close', exact: true }).click()
    await tunerDialog.waitFor({ state: 'hidden' })
  }

  // 5. Workflow Tab 4: MIDI Learn & Parameter Mapping
  if (want('workflow-midi')) {
    const midiDialog = page.getByRole('dialog', { name: 'MIDI CONTROL' })
    await captureModalShot(
      page,
      'workflow-midi',
      async () => {
        await page.getByRole('button', { name: 'MIDI', exact: true }).click()
        await midiDialog.waitFor({ state: 'visible' })
        const enableBtn = midiDialog.getByRole('button', { name: 'Enable MIDI', exact: true })
        if (await enableBtn.isVisible().catch(() => false)) {
          await enableBtn.click()
          await midiDialog
            .getByText('Scene Triggers')
            .waitFor({ state: 'visible', timeout: 3000 })
            .catch(() => {})
        }
      },
      async () => {
        await midiDialog.getByRole('button', { name: 'Close', exact: true }).click()
        await midiDialog.waitFor({ state: 'hidden' })
      },
      { settleMs: 200 },
    )
  }

  await captureLooperShots(page)

  // 6. Settings tabs (all 7 tabs)
  const settingsShots = [
    ['doc-settings-audio', 'Audio'],
    ['doc-settings-sound', 'Sound'],
    ['doc-settings-midi', 'MIDI'],
    ['doc-settings-camera', 'Camera'],
    ['doc-settings-general', 'General'],
    ['doc-settings-tone3000', 'Tone3000'],
    ['doc-settings-storage', 'Storage'],
  ].filter(([id]) => want(id))

  if (settingsShots.length > 0 || want('doc-header-perf')) {
    await setFinish(page, 'dark')
    await page.getByRole('button', { name: 'Settings', exact: true }).click()
    const settingsDialog = page.getByRole('dialog', { name: 'Settings' })
    await settingsDialog.waitFor({ state: 'visible' })
    if (want('doc-header-perf')) {
      // The readout fills in on its first half-second report.
      await page
        .waitForFunction(
          () => /\dms/.test(document.querySelector('[data-tour="header-perf"]')?.textContent || ''),
          undefined,
          { timeout: 5000 },
        )
        .catch(() => {})
      await captureElementShot(page, 'doc-header-perf', '[data-tour="header-perf"]', 12, 180)
    }
    for (const [id, tabLabel] of settingsShots) {
      await settingsDialog.getByRole('tab', { name: tabLabel, exact: true }).click()
      await captureElementShot(page, id, settingsDialog, 16, 260)
    }
    await page.keyboard.press('Escape')
    await settingsDialog.waitFor({ state: 'hidden' })
  }

  await captureRigDialogs(page)
}

/** The drawing on the sample capture's page in Model Details. */
const SAMPLE_AMP_IMAGE = `data:image/svg+xml,${encodeURIComponent(
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 640 360">
    <rect width="640" height="360" fill="#26221d"/>
    <rect x="90" y="40" width="460" height="290" rx="16" fill="#15130f" stroke="#3b352c" stroke-width="3"/>
    <rect x="110" y="60" width="420" height="58" rx="6" fill="#b8ad97"/>
    ${[150, 210, 270, 330, 390, 450].map((x) => `<circle cx="${x}" cy="89" r="15" fill="#1c1a16"/><path d="M${x} 89v-13" stroke="#e8dfcc" stroke-width="3"/>`).join('')}
    <circle cx="505" cy="89" r="7" fill="#e8501f"/>
    <rect x="110" y="132" width="420" height="180" rx="6" fill="#4a4234"/>
    <circle cx="215" cy="222" r="72" fill="#332d23"/><circle cx="215" cy="222" r="26" fill="#211d17"/>
    <circle cx="425" cy="222" r="72" fill="#332d23"/><circle cx="425" cy="222" r="26" fill="#211d17"/>
  </svg>`,
)}`

/**
 * TONE3000 needs an account, so Model Details shows a made-up capture that says it is a
 * sample. Its file is one of Neural Amp Modeler's example models.
 */
const SAMPLE_TONE = {
  id: 900001,
  user_id: 'sample',
  user: { id: 'sample', username: 'sample-creator', avatar_url: null, url: '' },
  created_at: '2026-12-01T12:00:00Z',
  updated_at: '2026-12-01T12:00:00Z',
  title: 'Sample 2x12 Combo',
  description:
    'A sample capture for the OpenAxe docs: one combo amp at several gain settings, with the bright switch on and off.',
  gear: 'amp',
  images: [SAMPLE_AMP_IMAGE],
  is_public: true,
  links: null,
  format: 'nam',
  license: 'cc-by',
  sizes: ['standard'],
  makes: [{ name: 'Sample Make' }],
  tags: [{ name: 'clean' }, { name: 'edge of breakup' }, { name: 'combo' }],
  models_count: 8,
  downloads_count: 128,
  favorites_count: 16,
  url: 'https://www.tone3000.com/',
}
const SAMPLE_MODELS = [2, 4, 6, 8]
  .flatMap((gain) => ['Bright', 'Normal'].map((voice) => `Sample 2x12 Combo Gain ${gain} ${voice}`))
  .map((name, i) => ({
    id: 900100 + i,
    created_at: SAMPLE_TONE.created_at,
    updated_at: SAMPLE_TONE.updated_at,
    user_id: 'sample',
    model_url: `https://www.tone3000.com/api/v1/models/${900100 + i}/download`,
    name,
    size: 'standard',
    architecture_version: '2',
    tone_id: SAMPLE_TONE.id,
  }))

async function captureRigDialogs(page) {
  if (!RIG_DIALOG_IDS.some(want)) return
  await setFinish(page, 'dark')
  const block = (name) =>
    page.getByRole('button', {
      name: `${name} block - click or Enter to edit, arrow keys to move`,
    })

  if (want('doc-copy-to-scenes')) {
    await block('Delay').click({ button: 'right' })
    await page.getByRole('menuitem', { name: /^Copy settings to scenes/ }).click()
    const dialog = page.getByRole('dialog', { name: /^Copy .* settings/ })
    await dialog.waitFor({ state: 'visible' })
    await dialog.getByRole('group').getByRole('button').nth(1).click()
    await captureElementShot(page, 'doc-copy-to-scenes', dialog.locator('> div'), 16, 300)
    await page.keyboard.press('Escape')
    await dialog.waitFor({ state: 'hidden' })
  }
  if (want('doc-metronome')) {
    await page.getByRole('button', { name: 'Metro', exact: true }).click({ button: 'right' })
    await captureElementShot(
      page,
      'doc-metronome',
      page.getByRole('dialog', { name: 'Metronome options' }),
      4,
      250,
    )
    await page.keyboard.press('Escape')
  }
  if (want('doc-help-menu') || want('doc-shortcuts')) {
    await page.getByRole('button', { name: 'Help & interactive tours' }).click()
    const menu = page.getByRole('menu', { name: 'Help & Tours' })
    if (want('doc-help-menu')) {
      // The menu is as tall as the window; a lower one keeps the picture short.
      await page.setViewportSize({ ...VIEWPORT, height: 600 })
      await captureElementShot(page, 'doc-help-menu', '[aria-label="Help menu"]', 2, 250)
      await page.setViewportSize(VIEWPORT)
    }
    await menu.getByRole('menuitem', { name: /^Keyboard Shortcuts/ }).click()
    const shortcuts = page.getByRole('dialog', { name: 'KEYBOARD SHORTCUTS' })
    await shortcuts.waitFor({ state: 'visible' })
    if (want('doc-shortcuts'))
      await captureElementShot(page, 'doc-shortcuts', shortcuts.locator('> div'), 16, 300)
    await page.keyboard.press('Escape')
    await shortcuts.waitFor({ state: 'hidden' })
  }
  if (!want('doc-search-by-audio') && !want('doc-model-details')) return

  await block('Amp').click()
  const catalog = page.getByRole('dialog', { name: 'Tone3000 catalog' })
  const openCatalog = async () => {
    await page
      .locator('[data-tour="block-inspector"] button[title^="Browse Tone3000"]')
      .first()
      .click()
    await catalog.waitFor({ state: 'visible', timeout: 10000 })
  }
  if (want('doc-search-by-audio')) {
    await openCatalog()
    await catalog.getByRole('button', { name: 'Search by Audio', exact: true }).click()
    await catalog.getByLabel('Choose audio file').setInputFiles({
      name: 'Backing Track.wav',
      mimeType: 'audio/wav',
      buffer: demoBackingTrackWav(),
    })
    await catalog.getByRole('button', { name: /find matching tones/i }).waitFor()
    await captureElementShot(
      page,
      'doc-search-by-audio',
      catalog.getByRole('region', { name: 'Search by Audio' }),
      12,
      500,
    )
    await catalog.getByRole('button', { name: 'Close', exact: true }).click()
    await catalog.waitFor({ state: 'hidden' })
  }
  if (want('doc-model-details')) {
    const model = await readFile(path.join(exampleModelsDir, 'wavenet.nam'), 'utf8')
    const api = '**/api/v1/**'
    await page.route(api, (route) => {
      const { pathname } = new URL(route.request().url())
      const list = (data) => ({
        json: { data, page: 1, page_size: 50, total: data.length, total_pages: 1 },
      })
      if (pathname.endsWith('/download'))
        return route.fulfill({ contentType: 'application/json', body: model })
      if (pathname.endsWith('/tones/search')) return route.fulfill(list([SAMPLE_TONE]))
      if (pathname.endsWith('/models')) return route.fulfill(list(SAMPLE_MODELS))
      return route.fulfill({ status: 404, json: {} })
    })
    await page.evaluate(() =>
      sessionStorage.setItem(
        't3k_tokens',
        JSON.stringify({ access_token: 'x', refresh_token: 'x', expires_at: Date.now() + 3.6e6 }),
      ),
    )
    await openCatalog()
    await catalog.getByRole('button', { name: 'BROWSE FULL CATALOG' }).click()
    await catalog
      .getByRole('button', { name: `View details for ${SAMPLE_TONE.title}` })
      .first()
      .click()
    const details = page.getByRole('dialog', { name: 'Model Details' })
    for (const { name } of SAMPLE_MODELS.slice(0, 3)) {
      await details.getByRole('button', { name: `Download ${name}`, exact: true }).click()
      await details
        .getByRole('button', { name: `Download ${name}`, exact: true })
        .waitFor({ state: 'hidden' })
    }
    await details.getByRole('button', { name: 'Load', exact: true }).first().click()
    await catalog.waitFor({ state: 'hidden' })
    const inspector = page.locator('[data-tour="block-inspector"]')
    await inspector.getByRole('button', { name: 'Model Details', exact: true }).click()
    await details.getByText('Tone Variants (8)').waitFor()
    await page
      .getByText(/^Downloaded/)
      .first()
      .waitFor({ state: 'hidden', timeout: 15000 })
    await captureElementShot(page, 'doc-model-details', details, 16, 600)
    await page.keyboard.press('Escape')
    await details.waitFor({ state: 'hidden' })
    await page.unroute(api)
    await page.evaluate(() => sessionStorage.removeItem('t3k_tokens'))
  }
}

/** TABS: the tab workspace with a demo song loaded and the DI still playing. */
async function captureTabs(page) {
  await setFinish(page, 'dark')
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
  await page.waitForTimeout(1500)
  if (want('feature-tabs')) await capturePageShot(page, 'feature-tabs', 400)
  // The score scrolls to the first bar, which cuts its title off.
  await captureScreens(page, TABS_SCREENS, 2000, () =>
    page.evaluate(() => {
      let el = document.querySelector('.at-surface')
      while (el && el.scrollTop === 0) el = el.parentElement
      el?.scrollTo({ top: 0, behavior: 'instant' })
    }),
  )
  if (want('tabs-fretboard')) {
    const showFret = page.getByRole('button', { name: 'Show fretboard / keypad', exact: true })
    if (await showFret.isVisible().catch(() => false)) {
      await showFret.click()
      await page.waitForTimeout(300)
    }
    await captureElementShot(page, 'tabs-fretboard', '[data-tour="tab-fretboard"]', 12, 300)
  }
  if (want('tabs-practice')) {
    const open = page.getByRole('button', { name: 'Practice controls', exact: true }).first()
    await open.click()
    await captureElementShot(
      page,
      'tabs-practice',
      page.locator('[data-popover-surface][data-open="true"]'),
      4,
      300,
    )
    await page.keyboard.press('Escape')
  }
  if (want('tabs-toolbox')) {
    const editBtn = page.getByRole('button', { name: /^Edit$/i }).first()
    if (await editBtn.isVisible().catch(() => false)) {
      await editBtn.click()
      await page.waitForTimeout(300)
    }
    await captureElementShot(page, 'tabs-toolbox', '[data-tour="tab-toolbox"]', 12, 300)
  }
  if (want('tabs-print')) {
    await page.getByRole('button', { name: 'File', exact: true }).first().click()
    await page.getByRole('button', { name: 'Print / PDF' }).click()
    const printDialog = page.getByRole('dialog', { name: 'Print options' })
    await printDialog.waitFor({ state: 'visible', timeout: 10000 })
    await captureElementShot(page, 'tabs-print', printDialog.locator('> div'), 16, 300)
    await page.keyboard.press('Escape')
    await printDialog.waitFor({ state: 'hidden' })
  }
  if (want('tabs-export-video')) {
    await page.getByRole('button', { name: 'File', exact: true }).first().click()
    await page
      .getByText(/Export Video/i)
      .first()
      .click()
    const vidDialog = page.getByRole('dialog', { name: /export video/i })
    await vidDialog.waitFor({ state: 'visible', timeout: 10000 })
    await captureElementShot(page, 'tabs-export-video', vidDialog, 16, 300)
    await page.keyboard.press('Escape')
    await vidDialog.waitFor({ state: 'hidden' }).catch(() => {})
  }
}

/** THEORY: Scales + Chords, Circle, Progressions, Ear, Sheet modes. */
async function captureTheory(page) {
  await setFinish(page, 'dark')
  await page.getByTitle('Theory — scales, chords, progressions, and ear training').click()
  await page.locator('[data-tour="theory-stage"]').waitFor({ state: 'visible', timeout: 15000 })
  await page.waitForTimeout(1200)
  if (want('feature-theory')) await capturePageShot(page, 'feature-theory', 400)
  // On a phone the library covers the view, so close it for the shot.
  await captureScreens(page, THEORY_SCREENS, 900, async () => {
    const close = page.getByRole('button', { name: /^Close( library)?$/i }).first()
    if (!(await close.isVisible().catch(() => false))) return undefined
    await close.click()
    return () => page.getByRole('button', { name: 'Show library', exact: true }).first().click()
  })

  const modeShots = [
    ['theory-chords', 'Chords'],
    ['theory-circle', 'Circle'],
    ['theory-progressions', 'Progressions'],
    ['theory-ear', 'Ear'],
    ['theory-sheet', 'Sheet'],
  ]
  const modesBar = page.locator('[data-tour="theory-modes"]')
  for (const [id, label] of modeShots) {
    if (!want(id)) continue
    await modesBar.getByText(label, { exact: true }).click()
    await capturePageShot(page, id, 500)
  }
}

/** PLAYER: a synthetic backing track loaded, so the waveform and transport show. */
async function capturePlayer(page) {
  await setFinish(page, 'dark')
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
  await page.waitForTimeout(2000)
  if (want('feature-player')) await capturePageShot(page, 'feature-player', 400)
  if (want('player-setlists')) {
    await page.getByText('Sets', { exact: true }).first().click()
    await captureElementShot(page, 'player-setlists', '[data-tour="media-setlists"]', 12, 300)
  }
  if (want('player-tonelink')) {
    await page.locator('button', { hasText: '+ Marker' }).first().click()
    await page.locator('[data-tour="media-tonelink"] button').first().click()
    // The start on one scene of a preset, the marker on another.
    for (const [section, scene] of [
      ['Start', '1 · Clean'],
      ['Marker A', '6 · Lead'],
    ]) {
      await page.getByRole('combobox', { name: `Preset for ${section}` }).click()
      await page.getByRole('option', { name: 'Effects Rig' }).click()
      await page.getByRole('combobox', { name: `Scene for ${section}` }).click()
      await page.getByRole('option', { name: scene }).click()
    }
    await page.waitForTimeout(250)
    const popover = page.locator('[role="dialog"], [data-popover-panel]').last()
    if (await popover.isVisible().catch(() => false)) {
      await captureElementShot(page, 'player-tonelink', popover, 16, 200)
    } else {
      await capturePageShot(page, 'player-tonelink', 200)
    }
    await page.keyboard.press('Escape')
  }
}

/** CAPTURE: step 1 source picker + built-in demo pair aligned. */
async function captureCapture(page) {
  await setFinish(page, 'dark')
  await page.getByTitle('Capture & train .nam models').click()
  await page.locator('[data-tour="capture-source"]').waitFor({ state: 'visible', timeout: 15000 })
  if (want('capture-source')) {
    await captureElementShot(page, 'capture-source', '[data-tour="capture-source"]', 16, 300)
  }
  if (want('feature-capture')) {
    await page.getByRole('button', { name: /load demo/i }).click()
    await page
      .getByText(/alignment & diagnostics/i)
      .first()
      .waitFor({ timeout: 30000 })
    await page.waitForTimeout(1500)
    await capturePageShot(page, 'feature-capture', 400)
  }
}

/** VISUALS: Distilled Cube, Cymatics, and Modulation panel. */
async function captureVisuals(page) {
  await setFinish(page, 'dark')
  await page.getByTitle('Audio-reactive visuals').click()
  const scenes = [
    ['Distilled Cube', 'feature-visuals-cube'],
    ['Cymatics', 'visuals-scene-cymatics'],
  ]
  for (const [name, base] of scenes) {
    const needMod = base === 'feature-visuals-cube' && want('visuals-modulation')
    const needRec = base === 'feature-visuals-cube' && want('visuals-record')
    const screens = base === 'feature-visuals-cube' ? VISUALS_SCREENS : []
    if (!want(base) && !needMod && !needRec && !screens.some(wantScreen)) continue
    await page.getByRole('button', { name, exact: true }).click()
    await page.waitForTimeout(600)
    await page
      .getByText(/^\d+ fps$/)
      .filter({ visible: true })
      .first()
      .waitFor({ timeout: 30000 })
      .catch(() => {})
    await page.waitForTimeout(2000)
    await page
      .locator('[data-tour="visuals-audio-source"]')
      .evaluate((el) => el.scrollIntoView({ block: 'end' }))
    if (want(base)) await capturePageShot(page, base, 400)
    await captureScreens(page, screens, 2500)
    if (needMod) {
      // The section is below the fold of the scrolling panel: bring it up, and
      // clip to the panel so the player dock under it stays out of the shot.
      const section = page.locator('[data-tour="visuals-modulation"]')
      const clip = await section.evaluate((el) => {
        el.scrollIntoView({ block: 'start' })
        let panel = el.parentElement
        while (panel && !/auto|scroll/.test(getComputedStyle(panel).overflowY)) {
          panel = panel.parentElement
        }
        const a = el.getBoundingClientRect()
        const b = (panel ?? document.documentElement).getBoundingClientRect()
        const top = Math.max(a.top, b.top)
        return {
          x: b.left,
          y: top,
          width: b.width,
          height: Math.min(a.bottom, b.bottom, innerHeight) - top,
        }
      })
      await page.waitForTimeout(250)
      await writeWebp(await page.screenshot({ type: 'png', clip }), 'visuals-modulation')
    }
    if (needRec) {
      const recDetails = page.locator('[data-tour="visuals-record"]')
      await recDetails.locator('summary').click()
      await recDetails.scrollIntoViewIfNeeded()
      await captureElementShot(page, 'visuals-record', recDetails, 12, 250)
      await recDetails.locator('summary').click()
    }
  }
}

main().catch((err) => {
  console.error(err)
  process.exit(1)
})
