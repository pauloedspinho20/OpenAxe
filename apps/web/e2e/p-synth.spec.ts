import { test, expect } from '@playwright/test'

/**
 * The P-Synth block in the real app: its console from the palette, and a
 * MIDI chord through midiAccess, the rig worklet and the WASM core.
 */

declare global {
  interface Window {
    __fakeMidiInput?: {
      onmidimessage: ((event: { data: Uint8Array; timeStamp: number }) => void) | null
    }
  }
}

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => {
    localStorage.setItem('openaxe:factory-setup-dismissed', '1')
    localStorage.setItem('openaxe:onboarding-dismissed', '1')
    const input = { id: 'e2e-keys', name: 'E2E Keys', manufacturer: '', onmidimessage: null }
    window.__fakeMidiInput = input
    Object.defineProperty(navigator, 'requestMIDIAccess', {
      configurable: true,
      value: async () => ({ inputs: new Map([[input.id, input]]), onstatechange: null }),
    })
  })
  await page.goto('/')
})

test('P-Synth is in the palette and its console edits the block', async ({ page }, testInfo) => {
  const errors: string[] = []
  page.on('pageerror', (e) => errors.push(e.message))
  await page
    .getByRole('dialog', { name: 'Power on' })
    .getByRole('button', { name: 'Power on' })
    .click()
  await expect(page.getByRole('button', { name: 'Power off' })).toBeVisible({ timeout: 30_000 })
  await page.getByRole('button', { name: 'Add a block at row 1, column 6' }).click()
  await page.getByRole('menuitem', { name: 'P-Synth', exact: true }).click()
  await page
    .getByRole('button', { name: 'P-Synth block - click or Enter to edit, arrow keys to move' })
    .click()
  await expect(page.getByRole('slider', { name: 'Resonance', exact: true }).first()).toBeVisible()
  await testInfo.attach('inspector', { body: await page.screenshot(), contentType: 'image/png' })

  await page.getByRole('button', { name: 'Effect Details' }).first().click()
  const dialog = page.getByRole('dialog', { name: 'P-Synth Details' })
  for (const name of [
    'Note Source',
    'Voices',
    'Osc A',
    'Osc B',
    'Mix',
    'Filter',
    'Envelopes',
    'LFO',
    'Poly Mod',
    'Output',
  ]) {
    await expect(dialog.getByRole('heading', { name, exact: true })).toBeVisible()
  }

  const waves = dialog.getByRole('group', { name: 'Osc A Wave' })
  await waves.getByRole('button', { name: 'Pulse' }).click()
  await expect(waves.getByRole('button', { name: 'Saw' })).toHaveAttribute('aria-pressed', 'true')
  await expect(waves.getByRole('button', { name: 'Pulse' })).toHaveAttribute('aria-pressed', 'true')

  const preset = dialog.getByRole('combobox', { name: 'Block preset' })
  await preset.click()
  await page.getByRole('option', { name: 'Sync Lead' }).click()
  await expect(dialog.getByRole('switch', { name: 'Unison' })).toHaveAttribute(
    'aria-checked',
    'true',
  )
  await expect(dialog.getByRole('switch', { name: 'Sync to B' })).toHaveAttribute(
    'aria-checked',
    'true',
  )
  await testInfo.attach('console', { body: await page.screenshot(), contentType: 'image/png' })
  expect(errors).toEqual([])
})

test('a MIDI chord plays all of its notes at once', async ({ page, browserName }) => {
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
    const midi = await import('/src/midi/midiAccess.ts')
    const rig = await GraphRig.create(ctx)
    const synth = await rig.addBlock('poly-synth', 0, 0)
    rig.connect({ blockId: 'IN', port: 0 }, { blockId: synth, port: 0 })
    rig.connect({ blockId: synth, port: 0 }, { blockId: 'OUT', port: 0 })
    rig.getBlock(synth)!.setParams({ source: 'midi', a_release: 50, osc_b_level: 0 })

    const analyser = ctx.createAnalyser()
    analyser.fftSize = 16384
    analyser.smoothingTimeConstant = 0
    const mute = ctx.createGain()
    mute.gain.value = 0
    rig.outputNode.connect(analyser)
    analyser.connect(mute)
    mute.connect(ctx.destination)
    const level = (hz: number) => {
      const bins = new Float32Array(analyser.frequencyBinCount)
      analyser.getFloatFrequencyData(bins)
      const at = Math.round((hz * analyser.fftSize) / ctx.sampleRate)
      return Math.max(...bins.slice(at - 1, at + 2))
    }
    await midi.requestMidiAccess()
    const send = (...data: number[]) =>
      window.__fakeMidiInput!.onmidimessage!({
        data: new Uint8Array(data),
        timeStamp: performance.now(),
      })
    // A3, C#4, E4 and, not played, B3.
    const notes = [57, 61, 64]
    const hz = (n: number) => 440 * 2 ** ((n - 69) / 12)
    for (const n of notes) send(0x90, n, 100)
    await sleep(900)
    const played = notes.map((n) => level(hz(n)))
    const silent = level(hz(59))
    for (const n of notes) send(0x80, n, 0)
    await sleep(1200)
    const after = level(hz(57))
    await rig.dispose()
    await ctx.close()
    return { played, silent, after }
  })
  if (!result) {
    test.skip(browserName === 'firefox', 'no audio output device on this runner')
    throw new Error('AudioContext never started')
  }
  for (const db of result.played) {
    expect(db).toBeGreaterThan(-45)
    expect(db).toBeGreaterThan(result.silent + 20)
  }
  expect(result.after).toBeLessThan(Math.min(...result.played) - 40)
})
