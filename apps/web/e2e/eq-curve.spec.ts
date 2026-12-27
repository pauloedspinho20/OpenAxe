import { test, expect } from '@playwright/test'

/** wasm engine init + AudioWorklet registration - generous under parallel cross-browser load. */
const POWER_ON_TIMEOUT = 30000

/**
 * The EQ's curve and its handles (#644). The curve comes from the real engine module,
 * which jsdom cannot load; core's CTest suite checks its numbers against audio.
 */
test('drags an EQ band on the curve', async ({ page }, testInfo) => {
  await page.addInitScript(() => {
    localStorage.clear()
    localStorage.setItem('openaxe:factory-setup-dismissed', '1')
    localStorage.setItem('openaxe:onboarding-dismissed', '1')
  })
  await page.goto('/')
  await page
    .getByRole('dialog', { name: 'Power on' })
    .getByRole('button', { name: 'Power on' })
    .click()
  await expect(page.getByRole('button', { name: 'Power off' })).toBeVisible({
    timeout: POWER_ON_TIMEOUT,
  })
  // The starter preset can land just after power-on and would replace a block added before it.
  await expect(page.locator('[aria-label^="Comp block"]')).toBeVisible()
  await page.getByRole('button', { name: 'Add a block at row 1, column 6' }).click()
  await page.getByRole('menuitem', { name: 'EQ', exact: true }).click()
  await page.getByRole('button', { name: 'Effect Details' }).click()

  const dialog = page.getByRole('dialog', { name: 'EQ Details' })
  const line = dialog.locator('polyline')
  const band = dialog.getByRole('slider', { name: 'Band 2', exact: true })
  await expect(line).toBeAttached()
  const heights = async () =>
    (await line.getAttribute('points'))!.split(' ').map((p) => Number(p.split(',')[1]))
  expect(Math.max(...(await heights()))).toBeCloseTo(0.5, 3) // flat
  expect(Math.min(...(await heights()))).toBeCloseTo(0.5, 3)

  await band.hover() // scrolls it into view and waits for the dialog to stop moving
  const box = (await band.boundingBox())!
  const x = box.x + box.width / 2
  const y = box.y + box.height / 2
  await page.mouse.move(x, y)
  await page.mouse.down()
  await page.mouse.move(x + 40, y - 60, { steps: 5 })
  await page.mouse.up()
  await expect(band).toHaveAttribute('aria-valuetext', /kHz|[6-9]\d\d Hz/)
  const gain = Number(await band.getAttribute('aria-valuenow'))
  expect(gain).toBeGreaterThan(6)
  // The curve's top is the band's own gain, on the plot's +/-18 dB scale.
  await expect.poll(async () => 18 - 36 * Math.min(...(await heights()))).toBeCloseTo(gain, 1)

  // Scrolling over a band is a mouse gesture; WebKit's mobile emulation has no wheel.
  if (!testInfo.project.use.isMobile) {
    await page.mouse.wheel(0, -200)
    await expect(band).toHaveAttribute('aria-valuetext', /Q 1\.0/)
  }

  const choose = async (menu: string, option: string) => {
    await dialog.getByRole('combobox', { name: menu }).click()
    await page.getByRole('option', { name: option, exact: true }).click()
  }

  // A notch cuts all the way down at the band's frequency, whatever its gain was.
  await choose('Band 2 Type', 'Notch')
  await expect(band).not.toHaveAttribute('aria-valuetext', /dB/)
  await expect.poll(async () => Math.max(...(await heights()))).toBeGreaterThan(0.8)
  expect(Math.min(...(await heights()))).toBeCloseTo(0.5, 2)
  await choose('Band 2 Type', 'Bell')

  // The steeper cut sits lower at the bottom of the range. Arrow right is a semitone;
  // six keep both slopes on the plot.
  await dialog.getByRole('slider', { name: 'High-pass filter' }).focus()
  for (let i = 0; i < 6; i++) await page.keyboard.press('ArrowRight')
  const gentle = (await heights())[0]!
  await choose('HPF Slope', '24 dB/oct')
  await expect.poll(async () => (await heights())[0]!).toBeGreaterThan(gentle + 0.1)
})
