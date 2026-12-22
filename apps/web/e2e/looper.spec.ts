import { test, expect, type Page } from '@playwright/test'

/**
 * The Looper from a footswitch and on screen (issue #716), in a real browser: a mocked
 * Web MIDI pedal -> midiAccess -> the rig -> the worklet -> the WASM core, and back to
 * the card. The block is not in the palette yet (issue #719), so the store adds it.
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
async function setUp(page: Page) {
  await page
    .getByRole('dialog', { name: 'Power on' })
    .getByRole('button', { name: 'Power on' })
    .click()
  await expect(page.getByRole('button', { name: 'Power off' })).toBeVisible({ timeout: 30_000 })
  // The preset loads after that, and would replace a block added before it.
  await expect(page.getByText('Effects Rig')).toBeVisible()
  await expect(page.getByRole('button', { name: /^Reverb block/ })).toBeVisible()
  await page.evaluate(async (commands) => {
    const { useGraphStore } = await import('/src/state/graphStore.ts')
    const { useMidiStore } = await import('/src/state/midiStore.ts')
    const { requestMidiAccess } = await import('/src/midi/midiAccess.ts')
    useGraphStore.getState().addBlock('looper', 1, 6)
    await requestMidiAccess()
    useMidiStore.setState({
      mappings: commands.map((command, i) => ({
        id: command,
        match: { type: 'cc' as const, channel: 0, number: 20 + i },
        action: { kind: 'looper' as const, command },
      })),
    })
  }, COMMANDS)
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
  page.getByRole('button', { name: new RegExp(`^Looper block, ${state} - `) })

test('a whole loop from the floor: record, two layers, undo, scene change, stop, clear', async ({
  page,
  browserName,
}) => {
  await skipWithoutAudio(page, browserName)
  await setUp(page)
  await expect(card(page, 'empty')).toBeVisible()
  await step(page, 'record')
  await expect(card(page, 'recording')).toBeVisible()
  await expect(card(page, 'recording')).toContainText(/1:\d\d left/)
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
  await setUp(page)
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

test('a loop is as long as the time between the presses (p95 within 2 ms)', async ({
  page,
  browserName,
}) => {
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
