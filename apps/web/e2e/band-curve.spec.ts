import { test, expect } from '@playwright/test'

/** wasm engine init + AudioWorklet registration - generous under parallel cross-browser load. */
const POWER_ON_TIMEOUT = 30000

/** The multiband compressor's display (#796), over the real engine, whose readings jsdom can't give. */
test('drags the bands of a multiband compressor', async ({ page, isMobile }) => {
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
  await page.getByRole('menuitem', { name: 'M-Comp', exact: true }).click()
  await page.getByRole('button', { name: 'Effect Details' }).click()

  const dialog = page.getByRole('dialog', { name: 'M-Comp Details' })
  const bands = dialog.getByRole('group', { name: 'Compressor bands' })
  await expect(bands.getByRole('slider')).toHaveCount(8)

  // On a computer every control is on the screen at once, with no scrolling.
  if (!isMobile) {
    const size = page.viewportSize()!
    for (const viewport of [
      { width: 1440, height: 780 },
      { width: 1280, height: 720 },
      { width: 1024, height: 700 },
    ]) {
      await page.setViewportSize(viewport)
      await expect
        .poll(() =>
          dialog.evaluate((root) => {
            const box = root.getBoundingClientRect()
            const controls = [...root.querySelectorAll('[role="slider"], button')]
            return controls.filter((el) => {
              const r = el.getBoundingClientRect()
              return (
                r.top < box.top || r.bottom > box.bottom || r.left < box.left || r.right > box.right
              )
            }).length
          }),
        )
        .toBe(0)
    }
    await page.setViewportSize(size)
  }

  const drag = async (name: string, dx: number, dy: number) => {
    const handle = bands.getByRole('slider', { name })
    await handle.hover() // scrolls it into view and waits for the dialog to stop moving
    const box = (await handle.boundingBox())!
    const x = box.x + box.width / 2
    const y = box.y + box.height / 2
    await page.mouse.move(x, y)
    await page.mouse.down()
    await page.mouse.move(x + dx, y + dy, { steps: 5 })
    await page.mouse.up()
    return handle
  }

  const split = await drag('Low split', 20, 0)
  expect(Number(await split.getAttribute('aria-valuenow'))).toBeGreaterThan(210)
  const gain = await drag('Mid gain', 0, -30)
  expect(Number(await gain.getAttribute('aria-valuenow'))).toBeGreaterThan(2)
  await gain.dblclick()
  await expect(gain).toHaveAttribute('aria-valuenow', '0')
  const threshold = await drag('High threshold', 0, 30)
  expect(Number(await threshold.getAttribute('aria-valuenow'))).toBeLessThan(-26)

  // The knobs below are the same params.
  await dialog.getByRole('button', { name: 'Compress the low band' }).click()
  await expect(bands.getByRole('slider', { name: 'Low threshold' })).toHaveAttribute(
    'aria-valuetext',
    /band off/,
  )
})
