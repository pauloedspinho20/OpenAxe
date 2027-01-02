import { test, expect, type Page } from '@playwright/test'

/**
 * The FM Synth block in the real app: its console from the palette, a MIDI
 * note through the rig worklet and the WASM core, and a DX7 bank from a file.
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

async function openConsole(page: Page) {
  await page
    .getByRole('dialog', { name: 'Power on' })
    .getByRole('button', { name: 'Power on' })
    .click()
  await expect(page.getByRole('button', { name: 'Power off' })).toBeVisible({ timeout: 30_000 })
  await page.getByRole('button', { name: 'Add a block at row 1, column 6' }).click()
  await page.getByRole('menuitem', { name: 'FM Synth', exact: true }).click()
  await page.getByRole('button', { name: /^FM Synth block - click/ }).click()
  await page.getByRole('button', { name: 'Effect Details' }).first().click()
  const dialog = page.getByRole('dialog', { name: 'FM Synth Details' })
  await expect(dialog.getByRole('heading', { name: 'Operators', exact: true })).toBeVisible()
  return dialog
}

const midi = (page: Page, ...bytes: number[]) =>
  page.evaluate((data) => {
    window.__fakeMidiInput?.onmidimessage?.({
      data: Uint8Array.from(data),
      timeStamp: performance.now(),
    })
  }, bytes)

/** 32 voices, each with its own algorithm and name; every operator is a plain tone. */
function bank(): Buffer {
  const op = [99, 99, 99, 99, 99, 99, 99, 0, 39, 0, 0, 0, 7 << 3, 0, 99, 1 << 1, 0]
  const data = Array.from({ length: 32 }, (_, i) => [
    ...Array.from({ length: 6 }, () => op).flat(),
    ...[99, 99, 99, 99, 50, 50, 50, 50],
    ...[i, 0, 35, 0, 0, 0, 0, 24],
    ...[...`TONE ${i + 1}`.padEnd(10)].map((c) => c.charCodeAt(0)),
  ]).flat()
  const sum = data.reduce((a, b) => a + b, 0)
  return Buffer.from([0xf0, 0x43, 0, 9, 0x20, 0, ...data, -sum & 0x7f, 0xf7])
}

test('a MIDI note lights up the operators, and the Edit tab changes them', async ({ page }) => {
  const errors: string[] = []
  page.on('pageerror', (e) => errors.push(e.message))
  const dialog = await openConsole(page)
  const fill = dialog.getByRole('button', { name: 'Operator 1, heard' }).locator('span').first()
  const height = () => fill.evaluate((el) => new DOMMatrix(getComputedStyle(el).transform).d)
  // The fake microphone beeps, and the block would play that too.
  await dialog.getByRole('combobox', { name: 'Play from' }).click()
  await page.getByRole('option', { name: 'MIDI', exact: true }).click()
  await expect.poll(height).toBeLessThan(0.01)
  await page.evaluate(async () => {
    const access = await import('/src/midi/midiAccess.ts')
    await access.requestMidiAccess()
  })
  await midi(page, 0x90, 60, 100)
  await expect.poll(height).toBeGreaterThan(0.3)
  await midi(page, 0x80, 60, 0)
  await expect.poll(height, { timeout: 10_000 }).toBeLessThan(0.05)

  await dialog.getByRole('button', { name: 'Operator 1, heard' }).click()
  await expect(dialog.getByRole('heading', { name: 'Operator 1', exact: true })).toBeVisible()
  const point = dialog.getByRole('button', { name: /^Operator 1 envelope, stage 2/ })
  await point.scrollIntoViewIfNeeded()
  const level = dialog.getByRole('spinbutton', { name: 'Op 1 Level 2' })
  await expect(level).toHaveValue('80')
  const box = (await point.boundingBox())!
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
  await page.mouse.down()
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2 + 30, { steps: 4 })
  await page.mouse.up()
  expect(Number(await level.inputValue())).toBeLessThan(70)
  expect(errors).toEqual([])
})

test('a DX7 bank plays from its file, saves as presets, and undoes in one step', async ({
  page,
}, testInfo) => {
  const dialog = await openConsole(page)
  const algorithm = (n: number) =>
    dialog.getByRole('group', { name: `Algorithm ${n}`, exact: true })
  await expect(algorithm(5)).toBeVisible()
  await dialog
    .getByTestId('dx7-file-input')
    .setInputFiles({ name: 'Tones.syx', mimeType: '', buffer: bank() })
  await expect(algorithm(1)).toBeVisible()
  await dialog.getByRole('combobox', { name: 'DX7 voice' }).click()
  await page.getByRole('option', { name: '32. TONE 32' }).click()
  await expect(algorithm(32)).toBeVisible()
  await testInfo.attach('import', { body: await page.screenshot(), contentType: 'image/png' })
  await dialog.getByRole('button', { name: 'Save all' }).click()

  const presets = dialog.getByRole('combobox', { name: 'Block preset' })
  await expect(presets).toHaveText(/TONE 32/)
  // Changes this close together are one undo step.
  await page.waitForTimeout(400)
  await presets.click()
  await page.getByRole('option', { name: 'TONE 7', exact: true }).click()
  await expect(algorithm(7)).toBeVisible()

  await dialog.getByRole('button', { name: 'Close' }).click()
  await page.getByRole('button', { name: /^Undo/ }).click()
  // Undo puts the grid back, and the selection on its first block.
  await expect(page.getByRole('button', { name: /^Comp block - click/ })).toHaveAttribute(
    'aria-pressed',
    'true',
  )
  await page.getByRole('button', { name: /^FM Synth block - click/ }).click()
  await page.getByRole('button', { name: 'Effect Details' }).first().click()
  await expect(algorithm(32)).toBeVisible()
})
