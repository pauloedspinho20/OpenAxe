#!/usr/bin/env node
/**
 * Makes the promo video for social media by recording the real app, so a new
 * look only needs a new run. Text, order and timing are in promo.config.mjs.
 *
 *   pnpm promo                          # all formats -> apps/landing/promo/*.mp4
 *   pnpm promo --format=vertical        # one or more of landscape,vertical,square
 *   pnpm promo --text-only              # new captions over the last recording
 *   pnpm promo --shots=2,5              # record only these shots again (1 = first)
 *   pnpm promo --di=take.wav            # your own dry guitar: heard, and drives the visuals
 *   pnpm promo --sound=mix.wav          # finished audio instead of the app's sound
 *   pnpm promo --no-build               # record the app as it was last built
 *
 * Needs ffmpeg and a computer with a GPU. Recordings stay in promo/.cache.
 */
import { execFile, spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { promisify } from 'node:util'

import { DEMO_SOUND, FORMATS, SHOTS } from './promo.config.mjs'

const run = promisify(execFile)
const LANDING = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const ROOT = path.resolve(LANDING, '../..')
const OUT = path.join(LANDING, 'promo')
const CACHE = path.join(OUT, '.cache')
const PORT = 5181
const APP_URL = `http://127.0.0.1:${PORT}`
const FPS = 30
/** Every full-frame visual is drawn at this many CSS pixels per output pixel. */
const FULL_ZOOM = 1.5

const flag = (name) => process.argv.includes(`--${name}`)
const option = (name) =>
  process.argv.find((a) => a.startsWith(`--${name}=`))?.slice(name.length + 3)
const formats = option('format')?.split(',') ?? Object.keys(FORMATS)
const only = option('shots')?.split(',').map(Number)
const di = option('di') && path.resolve(process.env.INIT_CWD ?? '.', option('di'))
const sound = option('sound') && path.resolve(process.env.INIT_CWD ?? '.', option('sound'))

const starts = SHOTS.map((_, i) => SHOTS.slice(0, i).reduce((t, s) => t + s.seconds, 0))
const LENGTH = SHOTS.reduce((t, s) => t + s.seconds, 0)
const clipFile = (format, i) => path.join(CACHE, format, `${i + 1}.mp4`)
const SOUND_FILE = path.join(CACHE, 'sound.webm')

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const ffmpeg = (args) => run('ffmpeg', ['-y', '-v', 'error', ...args], { maxBuffer: 1 << 26 })

// --- The app -----------------------------------------------------------------

/**
 * Builds the app and serves that build: it is what people get, and it runs next
 * to a dev server (Vite allows one per project).
 */
async function startApp() {
  // Relative to apps/web: a build plugin there joins it to the project folder.
  const outDir = path.relative(path.join(ROOT, 'apps/web'), path.join(CACHE, 'app'))
  const vite = ['--filter', '@openaxe/web', 'exec', 'vite']
  if (!(flag('no-build') && existsSync(path.join(CACHE, 'app')))) {
    console.log('[promo] building the app')
    await run('pnpm', [...vite, 'build', '--outDir', outDir, '--emptyOutDir'], {
      cwd: ROOT,
      maxBuffer: 1 << 26,
    })
  }
  const child = spawn(
    'pnpm',
    // prettier-ignore
    [...vite, 'preview', '--outDir', outDir, '--host', '127.0.0.1', '--port', String(PORT), '--strictPort'],
    { cwd: ROOT, stdio: ['ignore', 'ignore', 'pipe'], detached: true },
  )
  let errors = ''
  child.stderr.on('data', (data) => (errors += data))
  const stop = () => {
    try {
      process.kill(-child.pid, 'SIGTERM')
    } catch {}
  }
  for (let i = 0; i < 100; i++) {
    if (child.exitCode !== null) break
    if (
      await fetch(APP_URL).then(
        (r) => r.ok,
        () => false,
      )
    )
      return stop
    await sleep(300)
  }
  stop()
  throw new Error(`The app did not start on port ${PORT}.\n${errors}`)
}

/** Opens the app, powered on, with the guitar ready to play. */
async function openApp(browser, viewport, deviceScaleFactor) {
  const context = await browser.newContext({
    viewport,
    deviceScaleFactor,
    permissions: ['microphone'],
  })
  const page = await context.newPage()
  await page.addInitScript(() => {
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
    // Everything the app sends to the speakers, for the soundtrack.
    const connect = AudioNode.prototype.connect
    AudioNode.prototype.connect = function (target, ...rest) {
      if (target instanceof AudioDestinationNode) {
        this.context.promoTap ??= this.context.createMediaStreamDestination()
        window.promoStream = this.context.promoTap.stream
        connect.call(this, this.context.promoTap)
      }
      return connect.call(this, target, ...rest)
    }
  })
  await page.route('**/releases-data.json', (route) => route.abort())
  if (di) await page.route('**/di-samples/*.wav', (route) => route.fulfill({ path: di }))
  await page.goto(APP_URL, { waitUntil: 'domcontentloaded' })
  await page
    .getByRole('dialog', { name: 'Power on' })
    .getByRole('button', { name: 'Power on' })
    .click({ timeout: 30_000 })
  await page
    .getByRole('button', { name: 'Power off' })
    .waitFor({ state: 'attached', timeout: 30_000 })
  await page.getByRole('button', { name: 'INPUT', exact: true }).click()
  const input = page.getByRole('dialog', { name: 'Input' })
  await input.getByLabel('DI Sample').click()
  await page.getByRole('option', { name: DEMO_SOUND }).click()
  await input.getByRole('button', { name: 'Play', exact: true }).click()
  const playingSince = Date.now()
  await input.getByRole('button', { name: 'Close', exact: true }).click()
  await input.waitFor({ state: 'hidden' })
  return { page, playingSince, close: () => context.close() }
}

const TAB = [
  '\\title "Midnight Drive"',
  '\\tempo 104',
  '.',
  '\\track "Lead Guitar"',
  '\\staff {score tabs}',
  '\\tuning (E4 B3 G3 D3 A2 E2)',
  '(0.6 2.5 2.4).4 {ch "Em"} 0.6.8 2.5.8 (3.6 2.5 0.4).4 {ch "G"} 3.6.8 5.5.8 |',
  '(2.5 2.4 2.3).4 {ch "D"} 0.4.8 2.3.8 (0.5 2.4 2.3).4 {ch "A"} 2.3.8 0.2.8 |',
  '(0.6 2.5 2.4).4 0.6.8 2.5.8 (3.6 2.5 0.4).4 3.6.8 5.5.8 |',
  '(2.5 2.4 2.3).4 0.4.8 2.3.8 (0.5 2.4 2.3).4 2.3.8 0.2.8 |',
].join('\n')

const openView = (page, name) =>
  page.getByRole('button', { name, exact: false }).filter({ visible: true }).first().click()

/** Small screens hide some buttons: set up on a large one, then call the result to go back. */
async function onLargeScreen(page) {
  const viewport = page.viewportSize()
  await page.setViewportSize({ width: 1280, height: 720 })
  await sleep(300)
  return async () => {
    await page.setViewportSize(viewport)
    await sleep(700)
  }
}

/**
 * How each shot drives the app. The function prepares the screen and may return
 * another one, which plays the action while the shot records.
 */
const ACTIONS = {
  async visual(page, shot) {
    const shrink = await onLargeScreen(page)
    await openView(page, /Audio-reactive visuals|^visuals$/i)
    await page.getByRole('button', { name: shot.scene, exact: true }).first().click()
    await shrink()
    await page.evaluate(() => {
      const stage = document.querySelector('canvas[class*="canvas"]')?.parentElement
      if (!stage) throw new Error('The VISUALS stage was not found')
      stage.dataset.promo = ''
      const style = document.createElement('style')
      style.textContent = `body * { visibility: hidden }
        [data-promo] { position: fixed !important; inset: 0 !important; z-index: 9999;
          width: 100vw !important; height: 100vh !important; max-width: none !important;
          max-height: none !important; border-radius: 0 !important }
        [data-promo], [data-promo] > canvas { visibility: visible }`
      document.head.append(style)
    })
    await page.getByText(/^Compiling/).waitFor({ state: 'detached', timeout: 30_000 })
    await sleep(2500)
  },
  async rig(page) {
    // The second starter preset leaves room on the grid.
    await page.getByRole('button', { name: 'Next preset', exact: true }).first().click()
    await sleep(1200)
    return async () => {
      await sleep(400)
      for (const [row, column, block] of [
        [1, 5, 'Delay'],
        [1, 7, 'Reverb'],
        [2, 3, 'Chorus'],
      ]) {
        // Small screens turn the grid on its side.
        const [r, c] = page.viewportSize().width < 768 ? [column, row] : [row, column]
        const cell = page.getByRole('button', {
          name: `Add a block at row ${r}, column ${c}`,
          exact: true,
        })
        const free = page
          .getByRole('button', { name: /^Add a block at row/ })
          .filter({ visible: true })
        await ((await cell.count()) ? cell : free.first()).click()
        await sleep(400)
        await page.getByRole('menuitem', { name: block, exact: true }).click()
        await sleep(650)
      }
    }
  },
  async scenes(page) {
    await page.getByRole('button', { name: /^Delay block/ }).click()
    await page.evaluate(() => document.activeElement?.blur())
    await sleep(600)
    return async () => {
      for (const scene of ['3', '4', '5', '6']) {
        await sleep(650)
        await page.keyboard.press(scene)
      }
    }
  },
  async tabs(page) {
    const shrink = await onLargeScreen(page)
    await openView(page, /^Tabs/i)
    await page
      .locator('input[type="file"][accept*=".atex"]')
      .first()
      .setInputFiles({
        name: 'Midnight Drive.atex',
        mimeType: 'text/plain',
        buffer: Buffer.from(TAB),
      })
    const song = page.getByText('Midnight Drive').filter({ visible: true }).first()
    await song.click({ timeout: 15_000 })
    await page.locator('.at-surface svg').first().waitFor({ timeout: 30_000 })
    await shrink()
    // On small screens the library is a drawer over the song.
    if (page.viewportSize().width < 1024) {
      const close = page.getByRole('button', { name: /^Close/ }).filter({ visible: true })
      while (await close.count()) {
        await close.first().click()
        await sleep(400)
      }
    }
    await sleep(1200)
    // The bar's Play, not the Play mode button; it works once the sounds are loaded.
    await page.locator('button[aria-label="Play"]').filter({ visible: true }).last().click()
    await page
      .locator('button[aria-label="Pause"]')
      .filter({ visible: true })
      .first()
      .waitFor({ timeout: 30_000 })
  },
  async capture(page) {
    const shrink = await onLargeScreen(page)
    await openView(page, /Capture & train|^capture$/i)
    const press = (name) =>
      page.getByRole('button', { name }).filter({ visible: true }).first().click()
    await press(/^Load demo/i)
    // The demo goes straight to the alignment step.
    await sleep(1500)
    await press(/^Train →$/i)
    await press(/^Start training$/i)
    await shrink()
    // Long enough for a first piece of the loss curve.
    await sleep(8000)
    await page
      .locator('section[aria-label="WaveNet Training"] canvas')
      .evaluate((curve) => curve.scrollIntoView({ block: 'center' }))
  },
}

// --- Recording ---------------------------------------------------------------

/** Records the page for `seconds` through the browser's own frames, full size. */
async function recordPage(page, seconds, size, file, action) {
  const dir = `${file}.frames`
  await rm(dir, { recursive: true, force: true })
  await mkdir(dir, { recursive: true })
  const cdp = await page.context().newCDPSession(page)
  const frames = []
  const writes = []
  cdp.on('Page.screencastFrame', ({ data, metadata, sessionId }) => {
    const name = `${String(frames.length).padStart(5, '0')}.jpg`
    frames.push({ name, at: metadata.timestamp })
    writes.push(writeFile(path.join(dir, name), Buffer.from(data, 'base64')))
    cdp.send('Page.screencastFrameAck', { sessionId }).catch(() => {})
  })
  await cdp.send('Page.startScreencast', {
    format: 'jpeg',
    quality: 92,
    maxWidth: size.width,
    maxHeight: size.height,
  })
  await Promise.all([sleep(seconds * 1000 + 250), action?.()])
  await cdp.send('Page.stopScreencast')
  await Promise.all(writes)
  if (frames.length === 0) throw new Error('The browser sent no frames')
  // Frames only come when something moves, so each one lasts until the next.
  const list = frames.map((frame, i) => {
    const next = frames[i + 1]?.at ?? Math.max(frame.at + 1 / FPS, frames[0].at + seconds + 0.5)
    return `file '${path.join(dir, frame.name)}'\nduration ${(next - frame.at).toFixed(4)}`
  })
  await writeFile(
    `${dir}/list.txt`,
    `${list.join('\n')}\nfile '${path.join(dir, frames.at(-1).name)}'\n`,
  )
  // prettier-ignore
  await ffmpeg(['-f', 'concat', '-safe', '0', '-i', `${dir}/list.txt`,
    '-vf', `fps=${FPS},scale=${size.width}:${size.height}:flags=lanczos,setsar=1,format=yuv420p`,
    '-t', String(seconds), '-c:v', 'libx264', '-preset', 'fast', '-crf', '12', file])
  await rm(dir, { recursive: true, force: true })
  return frames.length / seconds
}

async function recordShots(browser, name) {
  const format = FORMATS[name]
  await mkdir(path.join(CACHE, name), { recursive: true })
  for (const [i, shot] of SHOTS.entries()) {
    const file = clipFile(name, i)
    if (only && !only.includes(i + 1) && existsSync(file)) continue
    const size = shot.full ? format : format.app
    const zoom = shot.full ? FULL_ZOOM : format.zoom
    const viewport = {
      width: Math.round(size.width / zoom),
      height: Math.round(size.height / zoom),
    }
    const { page, playingSince, close } = await openApp(browser, viewport, zoom)
    try {
      const action = await ACTIONS[shot.id](page, shot)
      if (shot.full) {
        // Wait until the guitar is where the soundtrack will be, so the visual
        // moves with what people hear.
        const wait = playingSince + starts[i] * 1000 - Date.now()
        if (wait > 0) await sleep(wait)
      }
      const fps = await recordPage(page, shot.seconds, size, file, action)
      console.log(
        `[promo] ${name} ${i + 1}/${SHOTS.length} ${shot.scene ?? shot.id}: ${fps.toFixed(0)} fps`,
      )
    } catch (error) {
      await page.screenshot({ path: `${file}.error.png` }).catch(() => {})
      throw new Error(
        `Shot ${i + 1} (${shot.scene ?? shot.id}, ${name}) failed: ${error.message}\nScreen: ${file}.error.png`,
        { cause: error },
      )
    } finally {
      await close()
    }
  }
}

/** One take of the guitar through the app, as long as the video. */
async function recordSound(browser) {
  const { page, close } = await openApp(browser, { width: 1280, height: 720 }, 1)
  try {
    // Start the guitar again with the recorder already running.
    await page
      .getByRole('button', { name: /^(INPUT|SAMPLE)$/ })
      .first()
      .click()
    const input = page.getByRole('dialog', { name: 'Input' })
    await input.getByRole('button', { name: /^(Stop|Pause)$/ }).click()
    await sleep(3000)
    await page.evaluate(() => {
      const recorder = new MediaRecorder(window.promoStream, { audioBitsPerSecond: 256_000 })
      const chunks = []
      recorder.ondataavailable = (e) => chunks.push(e.data)
      recorder.start()
      window.promoStop = () =>
        new Promise((resolve) => {
          recorder.onstop = async () => {
            const bytes = new Uint8Array(await new Blob(chunks).arrayBuffer())
            let text = ''
            for (let i = 0; i < bytes.length; i += 32768)
              text += String.fromCharCode(...bytes.subarray(i, i + 32768))
            resolve(btoa(text))
          }
          recorder.stop()
        })
    })
    await input.getByRole('button', { name: 'Play', exact: true }).click()
    await sleep(LENGTH * 1000 + 1000)
    await writeFile(
      SOUND_FILE,
      Buffer.from(await page.evaluate(() => window.promoStop()), 'base64'),
    )
  } finally {
    await close()
  }
}

// --- Text and assembly -------------------------------------------------------

const escape = (text) => text.replace(/&/g, '&amp;').replace(/</g, '&lt;')

/** Draws the panel surround and every caption as transparent images. */
async function drawText(browser, name) {
  const f = FORMATS[name]
  const font = async (weight) =>
    (
      await readFile(
        path.join(
          LANDING,
          `node_modules/@fontsource/jetbrains-mono/files/jetbrains-mono-latin-${weight}-normal.woff2`,
        ),
      )
    ).toString('base64')
  const lockup = (await readFile(path.join(ROOT, 'brand/openaxe-lockup-on-dark.svg'))).toString(
    'base64',
  )
  const colors = await readFile(path.join(ROOT, 'packages/ui/tokens/colors.css'), 'utf8')
  const css = `${colors}
    @font-face { font-family: Promo; font-weight: 400; src: url(data:font/woff2;base64,${await font(400)}) }
    @font-face { font-family: Promo; font-weight: 700; src: url(data:font/woff2;base64,${await font(700)}) }
    * { box-sizing: border-box; margin: 0 }
    body { width: ${f.width}px; height: ${f.height}px; font-family: Promo; color: var(--ink-1);
      position: relative; overflow: hidden; background: transparent; text-align: center }
    .caption { position: absolute; left: 50px; right: 50px; top: ${f.textTop}px }
    .title { font-size: ${f.title}px; font-weight: 700; line-height: 1.1; letter-spacing: -.03em; text-wrap: balance }
    .text { margin-top: ${f.title * 0.2}px; font-size: ${f.title * 0.46}px; color: var(--brand-gold) }
    .shade { position: absolute; inset: 0 }
    .full .shade { background: linear-gradient(transparent 45%, rgb(0 0 0 / 82%)) }
    .full .caption { top: auto; bottom: ${name === 'vertical' ? 400 : 80}px }
    .end .shade { background: rgb(10 10 10 / 72%) }
    .end .caption { inset: 0 50px; display: flex; flex-direction: column; align-items: center; justify-content: center }
    .end img { width: ${f.width * (name === 'landscape' ? 0.42 : 0.72)}px; margin-bottom: ${f.title * 0.9}px }
    .end .text { padding: .5em 1em; border-radius: 99px; background: var(--brand-gold); color: #14110d; font-weight: 700; font-size: ${f.title * 0.52}px }
    .note { margin-top: ${f.title * 0.5}px; font-size: ${f.title * 0.36}px }
    .hole { position: absolute; left: ${f.app.x}px; top: ${f.app.y}px; width: ${f.app.width}px; height: ${f.app.height}px;
      border-radius: 20px; outline: 2px solid rgb(255 255 255 / 18%); box-shadow: 0 0 0 4000px var(--chassis) }`
  const page = await browser.newPage({ viewport: { width: f.width, height: f.height } })
  const draw = async (html, file) => {
    await page.setContent(`<html data-theme="dark"><style>${css}</style>${html}`)
    await page.evaluate(() => document.fonts.ready)
    await page.screenshot({ path: path.join(CACHE, name, file), omitBackground: true })
  }
  await draw('<body><div class="hole"></div>', 'panel.png')
  for (const [i, shot] of SHOTS.entries()) {
    const kind = shot.card === 'end' ? 'full end' : shot.full ? 'full' : ''
    await draw(
      `<body class="${kind}"><div class="shade"></div><div class="caption">
        ${shot.card === 'end' ? `<img src="data:image/svg+xml;base64,${lockup}">` : ''}
        <div class="title">${escape(shot.title)}</div><div class="text">${escape(shot.text)}</div>
        ${shot.note ? `<div class="note">${escape(shot.note)}</div>` : ''}</div>`,
      `${i + 1}.png`,
    )
  }
  await page.close()
}

async function assemble(name) {
  const f = FORMATS[name]
  const dir = path.join(CACHE, name)
  const args = []
  const filters = []
  const cuts = []
  for (const [i, shot] of SHOTS.entries()) {
    if (!existsSync(clipFile(name, i)))
      throw new Error(`No recording of shot ${i + 1} (${name}). Run without --text-only first.`)
    const time = ['-t', String(shot.seconds)]
    // prettier-ignore
    args.push('-i', clipFile(name, i), '-loop', '1', '-framerate', String(FPS), ...time, '-i', path.join(dir, `${i + 1}.png`),
      '-loop', '1', '-framerate', String(FPS), ...time, '-i', path.join(dir, 'panel.png'))
    const [clip, text, panel] = [i * 3, i * 3 + 1, i * 3 + 2]
    // The recording holds JPEG colours. Compose in RGB, and end in the BT.709 every site expects.
    const rgb = 'scale=in_color_matrix=bt601:in_range=pc,format=gbrp'
    const base = shot.full
      ? `[${clip}:v]${rgb}[b${i}]`
      : `[${clip}:v]pad=${f.width}:${f.height}:${f.app.x}:${f.app.y},${rgb}[p${i}];[p${i}][${panel}:v]overlay=format=gbrp[b${i}]`
    // Two shots with the same words read as one: the text stays put.
    const repeated = SHOTS[i - 1]?.title === shot.title
    const enter = repeated ? '' : ',fade=in:st=0.05:d=0.3:alpha=1'
    const slide = repeated ? '0' : `'24*pow(1-min(t/0.45,1),3)'`
    filters.push(
      `${base};[${text}:v]format=rgba${enter}[t${i}];[b${i}][t${i}]overlay=x=0:y=${slide}:format=gbrp,trim=duration=${shot.seconds},setpts=PTS-STARTPTS,fps=${FPS},scale=out_color_matrix=bt709:out_range=tv,format=yuv420p[v${i}]`,
    )
    cuts.push(`[v${i}]`)
  }
  const audio = SHOTS.length * 3
  args.push('-i', sound ?? SOUND_FILE)
  // The take starts with the silence before Play; a finished mix is used as it is.
  const trim = sound ? '' : 'silenceremove=start_periods=1:start_threshold=-50dB,'
  filters.push(
    `${cuts.join('')}concat=n=${SHOTS.length}:v=1,fade=out:st=${LENGTH - 0.5}:d=0.5,setparams=range=tv:colorspace=bt709:color_primaries=bt709:color_trc=bt709[video]`,
    `[${audio}:a]${trim}aresample=48000,apad,atrim=duration=${LENGTH},loudnorm=I=-14:TP=-1.5:LRA=11,afade=out:st=${LENGTH - 1.5}:d=1.5[audio]`,
  )
  const file = path.join(OUT, `openaxe-promo-${name}.mp4`)
  // prettier-ignore
  await ffmpeg([...args, '-filter_complex', filters.join(';'), '-map', '[video]', '-map', '[audio]',
    '-t', String(LENGTH), '-r', String(FPS), '-c:v', 'libx264', '-preset', 'slow', '-crf', '18', '-pix_fmt', 'yuv420p',
    '-c:a', 'aac', '-ar', '48000', '-b:a', '256k', '-movflags', '+faststart', file])
  // The first moment the title is fully visible, as the picture shown before playing.
  await ffmpeg([
    '-ss',
    '1.5',
    '-i',
    file,
    '-frames:v',
    '1',
    '-q:v',
    '2',
    file.replace('.mp4', '.jpg'),
  ])
  console.log(`[promo] wrote ${path.relative(ROOT, file)} (${LENGTH} s)`)
}

async function main() {
  const unknown = formats.filter((name) => !FORMATS[name])
  if (unknown.length)
    throw new Error(`Unknown format ${unknown.join(', ')}: use ${Object.keys(FORMATS).join(', ')}`)
  for (const file of [di, sound])
    if (file && !existsSync(file)) throw new Error(`${file} does not exist`)
  await mkdir(CACHE, { recursive: true })
  const playwright = path.join(ROOT, 'apps/web/node_modules/playwright/index.mjs')
  const { chromium } = await import(pathToFileURL(playwright).href)
  const stopApp = flag('text-only') ? null : await startApp()
  let browser
  try {
    browser = await chromium.launch({
      // prettier-ignore
      args: ['--enable-unsafe-webgpu', '--enable-gpu', '--ignore-gpu-blocklist', '--use-angle=metal',
        '--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream', '--autoplay-policy=no-user-gesture-required'],
    })
    if (stopApp) {
      if (!sound && (!only || !existsSync(SOUND_FILE))) await recordSound(browser)
      // One format at a time: they would share the GPU and drop frames.
      for (const name of formats) await recordShots(browser, name)
    }
    for (const name of formats) await drawText(browser, name)
  } finally {
    await browser?.close()
    stopApp?.()
  }
  await Promise.all(formats.map(assemble))
}

main().catch((error) => {
  console.error(`[promo] ${error.message}`)
  process.exit(1)
})
