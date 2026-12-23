import { test, expect, type Page } from '@playwright/test'

/**
 * The Looper from a footswitch and on screen (issue #716), in a real browser: a mocked
 * Web MIDI pedal -> midiAccess -> the rig -> the worklet -> the WASM core, and back to
 * the card.
 */

declare global {
  interface Window {
    __fakeMidiInput?: {
      onmidimessage: ((event: { data: Uint8Array; timeStamp: number }) => void) | null
    }
  }
}

const COMMANDS = ['record', 'play', 'overdub', 'stop', 'undo', 'clear', 'cycle'] as const

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => {
    localStorage.setItem('openaxe:factory-setup-dismissed', '1')
    localStorage.setItem('openaxe:onboarding-dismissed', '1')
    const input = { id: 'e2e-pedal', name: 'E2E Pedal', manufacturer: '', onmidimessage: null }
    window.__fakeMidiInput = input
    Object.defineProperty(navigator, 'requestMIDIAccess', {
      configurable: true,
      value: async () => ({ inputs: new Map([[input.id, input]]), onstatechange: null }),
    })
  })
  await page.goto('/')
})

/**
 * The Looper only moves while audio runs, and CI's Firefox runner has no output device,
 * so an AudioContext never starts there (see synth-midi.spec.ts).
 */
async function skipWithoutAudio(page: Page, browserName: string) {
  if (browserName !== 'firefox') return
  await page.mouse.click(2, 2)
  const running = await page.evaluate(async () => {
    const ctx = new AudioContext()
    const started = await Promise.race([
      ctx.resume().then(() => true),
      new Promise<false>((resolve) => setTimeout(() => resolve(false), 10_000)),
    ])
    void ctx.close()
    return started
  })
  test.skip(!running, 'no audio output device on this runner')
}

/** Powers on, puts a Looper in the rig and maps CC 20, 21, ... to COMMANDS. */
async function setUp(page: Page, withLooper = true) {
  await page
    .getByRole('dialog', { name: 'Power on' })
    .getByRole('button', { name: 'Power on' })
    .click()
  await expect(page.getByRole('button', { name: 'Power off' })).toBeVisible({ timeout: 30_000 })
  // The preset loads after that, and would replace a block added before it.
  await expect(page.getByText('Effects Rig')).toBeVisible()
  await expect(page.getByRole('button', { name: /^Reverb block/ })).toBeVisible()
  await page.evaluate(
    async ([commands, add]) => {
      const { useGraphStore } = await import('/src/state/graphStore.ts')
      const { useMidiStore } = await import('/src/state/midiStore.ts')
      const { requestMidiAccess } = await import('/src/midi/midiAccess.ts')
      if (add) useGraphStore.getState().addBlock('looper', 1, 6)
      await requestMidiAccess()
      useMidiStore.setState({
        mappings: commands.map((command, i) => ({
          id: command,
          match: { type: 'cc' as const, channel: 0, number: 20 + i },
          action: { kind: 'looper' as const, command },
        })),
      })
    },
    [COMMANDS, withLooper] as const,
  )
}

const step = (page: Page, command: (typeof COMMANDS)[number], value = 127) =>
  page.evaluate(
    ([number, v]) =>
      window.__fakeMidiInput?.onmidimessage?.({
        data: new Uint8Array([0xb0, number!, v!]),
        timeStamp: performance.now(),
      }),
    [20 + COMMANDS.indexOf(command), value],
  )

const card = (page: Page, state: string) =>
  page.getByRole('button', { name: new RegExp(`^Looper block, ${state}(, [^-]*)? - `) })

/** The inspector's readout. Its Looper has to be selected. */
const readout = (page: Page) => page.locator('[data-tour="looper-controls"]').first()

test('a whole loop from the floor: record, two layers, undo, scene change, stop, clear', async ({
  page,
  browserName,
}) => {
  await skipWithoutAudio(page, browserName)
  await setUp(page)
  await card(page, 'empty').click()
  await step(page, 'record')
  await expect(card(page, 'recording')).toBeVisible()
  await expect(readout(page)).toContainText(/1:\d\d left/)
  await page.waitForTimeout(600)
  await step(page, 'overdub')
  await expect(card(page, 'overdubbing')).toBeVisible()
  await page.waitForTimeout(700)
  await step(page, 'overdub')
  await expect(card(page, 'playing')).toBeVisible()
  await step(page, 'undo')
  const scene = page
    .getByRole('group', { name: 'Preset scenes' })
    .getByRole('button', { name: '4 Hall' })
  await scene.click()
  await expect(scene).toHaveAttribute('aria-pressed', 'true')
  await expect(card(page, 'playing')).toBeVisible()
  await step(page, 'stop')
  await expect(card(page, 'stopped')).toBeVisible()
  await step(page, 'clear')
  await expect(card(page, 'empty')).toBeVisible()

  // One switch for everything. Its first release shows it can be held; then holding clears.
  await step(page, 'cycle')
  await step(page, 'cycle', 0)
  await expect(card(page, 'recording')).toBeVisible()
  await page.waitForTimeout(600)
  await step(page, 'cycle')
  await step(page, 'cycle', 0)
  await expect(card(page, 'playing')).toBeVisible()
  await page.waitForTimeout(500)
  await step(page, 'cycle')
  await expect(card(page, 'empty')).toBeVisible({ timeout: 3000 })
})

test('the inspector buttons work by keyboard and say why one is unavailable', async ({
  page,
  isMobile,
  browserName,
}, testInfo) => {
  test.skip(isMobile, 'keyboard')
  await skipWithoutAudio(page, browserName)
  await setUp(page, false)
  // From the palette's menu, which offers one Looper for each rig.
  const add = page.getByRole('button', { name: 'Add a block at row 2, column 7', exact: true })
  await add.click()
  await page.getByRole('menuitem', { name: 'Looper', exact: true }).click()
  await expect(
    page.getByRole('button', { name: /^Looper - This rig already has a Looper/ }),
  ).toBeDisabled()
  await card(page, 'empty').click()
  const looper = page.getByRole('group', { name: 'Looper' })
  await looper.getByRole('button', { name: 'Record', exact: true }).focus()
  await page.keyboard.press('Enter')
  await expect(card(page, 'recording')).toBeVisible()
  await page.waitForTimeout(500)
  await looper.getByRole('button', { name: 'Play', exact: true }).focus()
  await page.keyboard.press('Space')
  await expect(card(page, 'playing')).toBeVisible()
  await looper.getByRole('button', { name: 'Half Speed', exact: true }).click()
  await expect(
    looper.getByRole('button', { name: 'Overdub. Turn off Half Speed to overdub.' }),
  ).toHaveAttribute('aria-disabled', 'true')
  await testInfo.attach('looper', { body: await page.screenshot(), contentType: 'image/png' })
})

test('with Sync, a loop is counted in, ends on the bar and says when the tempo leaves it (#718)', async ({
  page,
  isMobile,
  browserName,
}, testInfo) => {
  await skipWithoutAudio(page, browserName)
  await setUp(page)
  const tempo = (bpm: number) =>
    page.evaluate(async (value) => {
      const { useTempoStore } = await import('/src/state/tempoStore.ts')
      useTempoStore.getState().setBpm(value)
    }, bpm)
  await tempo(120) // a bar is two seconds
  await card(page, 'empty').click()
  const countIn = page.getByRole('slider', { name: /Count-in/ })
  await expect(countIn).toHaveAttribute('aria-disabled', 'true')
  await page.getByRole('button', { name: 'Sync the loop to the tempo' }).click()
  await expect(countIn).toHaveAttribute('aria-disabled', 'false')
  // Wait one audio burst so setParam('sync', 1) and setBpm(120) have been applied in the worklet.
  await page.waitForTimeout(150)
  await step(page, 'record')
  await expect(readout(page)).toContainText(/In [1-4]/)
  if (!isMobile) await testInfo.attach('armed', { body: await page.screenshot() })
  await expect(card(page, 'recording')).toBeVisible()
  await page.waitForTimeout(400) // the shortest loop is one bar
  await step(page, 'record')
  await expect(readout(page)).toContainText(/Ends in [1-4]/)
  await expect(card(page, 'playing')).toBeVisible()
  await expect(readout(page)).toContainText('/ 2.0 s')
  await expect(readout(page)).toContainText('Not saved')
  await tempo(200)
  await expect(readout(page)).toContainText('Off tempo: loop is 120 BPM in 4/4')
  await testInfo.attach('off-tempo', { body: await page.screenshot(), contentType: 'image/png' })
  await tempo(120)
  await expect(readout(page)).not.toContainText('Off tempo')

  // With the metronome on, Play waits for its bar.
  await step(page, 'stop')
  await expect(card(page, 'stopped')).toBeVisible()
  await tempo(60)
  await page.evaluate(async () => {
    const { useTempoStore } = await import('/src/state/tempoStore.ts')
    useTempoStore.getState().setMetronomeOn(true)
  })
  await page.waitForTimeout(1200)
  await step(page, 'play')
  await expect(card(page, 'armed')).toBeVisible()
  await step(page, 'stop')
  await expect(card(page, 'stopped')).toBeVisible()
})

test('a loop is as long as the time between the presses (p95 within 2 ms)', async ({
  page,
  browserName,
}) => {
  test.skip(
    browserName === 'webkit' && process.platform === 'linux',
    'WebKitGTK on Linux renders in ~100 ms GStreamer bursts with a broken output timestamp (docs/known-issues.md)',
  )
  test.slow()
  await page.mouse.click(2, 2)
  const result = await page.evaluate(async () => {
    const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))
    const ctx = new AudioContext()
    const running = await Promise.race([
      ctx.resume().then(() => true),
      sleep(10_000).then(() => false),
    ])
    if (!running) return null
    const { GraphRig } = await import('/src/engine/GraphRig.ts')
    const rig = await GraphRig.create(ctx)
    const id = await rig.addBlock('looper', 0, 0)
    rig.connect({ blockId: 'IN', port: 0 }, { blockId: id, port: 0 })
    rig.connect({ blockId: id, port: 0 }, { blockId: 'OUT', port: 0 })
    rig.outputNode.connect(ctx.destination)
    const press = async (action: 'record' | 'play' | 'clear', at: number) => {
      // The page gets to the message up to 20 ms late, some of it spent blocked.
      const late = at + Math.random() * 20
      await sleep(Math.max(0, at - performance.now()))
      while (performance.now() < late);
      rig.looperPedal({ action, pressed: true, hasRelease: false, timeStamp: at })
    }
    for (let i = 0; i < 20; i++) {
      await rig.getLooperStatus()
      await sleep(50)
    }
    const off: number[] = []
    for (let i = 0; i < 40; i++) {
      const start = performance.now() + 30
      const length = 200 + Math.random() * 200
      await press('record', start)
      await press('play', start + length)
      await sleep(300)
      const status = await rig.getLooperStatus()
      off.push(Math.abs((status?.length ?? 0) * 1000 - length))
      rig.looperPedal({ action: 'clear', pressed: true, hasRelease: false })
      await sleep(60)
    }
    await rig.dispose()
    await ctx.close()
    return off.sort((a, b) => a - b)
  })
  test.skip(result === null && browserName === 'firefox', 'no audio output device on this runner')
  console.log(
    `loop length p95 ${result?.[37]?.toFixed(2)} ms, worst ${result?.[39]?.toFixed(2)} ms`,
  )
  expect(result?.[37]).toBeLessThan(2)
})

test('a loop is saved, exported, linked to the preset and there again after a reload (#717)', async ({
  page,
  isMobile,
  browserName,
}, testInfo) => {
  test.skip(isMobile, 'the same dialog, driven by the keyboard and mouse here')
  await skipWithoutAudio(page, browserName)
  await setUp(page)
  await step(page, 'record')
  await page.waitForTimeout(700)
  await step(page, 'play')
  await card(page, 'playing').click()
  await page.getByRole('button', { name: 'Looper Details' }).click()
  const dialog = page.getByRole('dialog', { name: 'Looper Details' })
  await expect(dialog.getByText('This loop is not saved.')).toBeVisible()
  // Everything the inspector has is here too.
  await expect(dialog.getByText('Not saved', { exact: true })).toBeVisible()
  await dialog.getByRole('button', { name: 'Reverse', exact: true }).click()
  await expect(dialog.getByRole('button', { name: 'Reverse', exact: true })).toHaveAttribute(
    'aria-pressed',
    'true',
  )
  await dialog.getByRole('button', { name: 'Reverse', exact: true }).click()
  await dialog.getByRole('button', { name: 'Save Loop' }).click()
  await dialog.getByRole('textbox', { name: 'Loop name' }).fill('Verse')
  await page.keyboard.press('Enter')
  await expect(dialog.getByText('This loop is in the library.')).toBeVisible()
  await expect(card(page, 'playing')).toBeAttached()

  // Without a Save dialog, as in Firefox and Safari, the file is downloaded.
  await page.evaluate(() => Reflect.deleteProperty(window, 'showSaveFilePicker'))
  const download = page.waitForEvent('download')
  await dialog.getByRole('button', { name: 'Export Verse' }).click()
  expect((await download).suggestedFilename()).toBe('Verse.wav')

  await dialog.getByRole('combobox', { name: 'Loop that opens with this preset' }).click()
  await page.getByRole('option', { name: 'Verse' }).click()
  await testInfo.attach('library', { body: await page.screenshot(), contentType: 'image/png' })
  await dialog.getByRole('button', { name: 'Close' }).last().click()
  await page.getByRole('button', { name: 'SAVE', exact: true }).click()
  // Not REVERT going grey: it does that while the preset is still being written.
  await expect(page.getByText(/^Saved changes to/)).toBeVisible()

  await page.reload()
  await page
    .getByRole('dialog', { name: 'Power on' })
    .getByRole('button', { name: 'Power on' })
    .click()
  await expect(card(page, 'stopped')).toBeVisible({ timeout: 30_000 })
  await card(page, 'stopped').click()
  await expect(readout(page)).toContainText(/0\.0 \/ 0\.\d s/)
})

test('a loop from another sample rate loads as long as it was, two minutes included (#717)', async ({
  page,
  browserName,
}) => {
  await skipWithoutAudio(page, browserName)
  const result = await page.evaluate(async () => {
    const { GraphRig } = await import('/src/engine/GraphRig.ts')
    const { loopToWav } = await import('/src/looper/loopWav.ts')
    const { putCachedAsset } = await import('/src/engine/assetCache.ts')
    const ctx = new AudioContext()
    await ctx.resume()
    const rig = await GraphRig.create(ctx)
    await rig.addBlock('looper', 0, 0)
    const sampleRate = ctx.sampleRate === 44100 ? 48000 : 44100
    const samples = Float32Array.from({ length: sampleRate * 240 }, (_, i) => Math.sin(i / 50))
    await putCachedAsset('loop:long', loopToWav({ samples, sampleRate }))
    let longestBlock = 0
    let last = performance.now()
    const timer = setInterval(() => {
      longestBlock = Math.max(longestBlock, performance.now() - last)
      last = performance.now()
    }, 5)
    const start = performance.now()
    await rig.loopFiles.load('loop:long')
    const loadMs = performance.now() - start
    await rig.loopFiles.save('loop:again')
    const saveMs = performance.now() - start - loadMs
    clearInterval(timer)
    await new Promise((r) => setTimeout(r, 100))
    const status = await rig.getLooperStatus()
    await rig.dispose()
    await ctx.close()
    return { status, loadMs, saveMs, longestBlock }
  })
  console.log(JSON.stringify(result))
  expect(result.status).toMatchObject({ state: 'stopped', position: 0, unsaved: false })
  expect(result.status?.length).toBeCloseTo(120, 3)
})
