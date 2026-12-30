import { test, expect, type Page } from '@playwright/test'

/** wasm engine init + AudioWorklet registration - generous under parallel cross-browser load. */
const POWER_ON_TIMEOUT = 30000

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => {
    localStorage.clear()
    localStorage.setItem('openaxe:factory-setup-dismissed', '1')
    localStorage.setItem('openaxe:onboarding-dismissed', '1')
  })
  await page.goto('/')
})

const inspector = (page: Page) => page.locator('[data-tour="block-inspector"]')

async function choose(page: Page, select: string, option: string) {
  await inspector(page).getByRole('combobox', { name: select, exact: true }).click()
  await page.getByRole('option', { name: option, exact: true }).click()
}

/** The panel's height, and whether every control is beside the others and inside it. */
const layout = (page: Page) =>
  inspector(page).evaluate((root) => {
    const panel = root.firstElementChild!.getBoundingClientRect()
    const boxes = Array.from(root.querySelectorAll('[role="slider"], [role="combobox"]'), (el) =>
      el.getBoundingClientRect(),
    )
    return {
      height: panel.height,
      oneRow: Math.max(...boxes.map((b) => b.top)) < Math.min(...boxes.map((b) => b.bottom)),
      inside: boxes.every((b) => b.left >= panel.left && b.right <= panel.right),
    }
  })

test('every block has the same height and one row of controls', async ({ page, isMobile }) => {
  test.skip(isMobile, 'phones show the controls in a sheet')
  await page
    .getByRole('dialog', { name: 'Power on' })
    .getByRole('button', { name: 'Power on' })
    .click()
  await expect(page.getByRole('button', { name: 'Power off' })).toBeVisible({
    timeout: POWER_ON_TIMEOUT,
  })
  await expect(page.locator('[aria-label^="Comp block"]')).toBeVisible()

  const add = async (name: string, column: number) => {
    await page.getByRole('button', { name: `Add a block at row 1, column ${column}` }).click()
    await page.getByRole('menuitem', { name, exact: true }).click()
  }
  const expectOneRow = async () => {
    for (const width of [1280, 960]) {
      await page.setViewportSize({ width, height: 800 })
      await expect.poll(() => layout(page)).toEqual({ height: 128, oneRow: true, inside: true })
    }
    await page.setViewportSize({ width: 1280, height: 800 })
  }

  // The most controls a Delay shows.
  await add('Delay', 6)
  await expectOneRow()
  await choose(page, 'Model', 'Tape')
  await choose(page, 'Mode', 'Ping-Pong')
  await expectOneRow()

  // Used to take two rows even on a wide window.
  await add('Filter', 7)
  await choose(page, 'Mode', 'LFO')
  await expectOneRow()

  await add('EQ', 8)
  await expectOneRow()
})
