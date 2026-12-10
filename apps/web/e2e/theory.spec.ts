import { test, expect, type Page } from '@playwright/test'

/**
 * THEORY flows that need a real browser (issue #522): the backing-track
 * generator reaching alphaTab, the reference Sheet in every key, and a
 * generated item reopened from the library. Same boot as core-flow.spec.ts.
 */
test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => {
    if (sessionStorage.getItem('__openaxe_e2e_init')) return
    sessionStorage.setItem('__openaxe_e2e_init', '1')
    localStorage.clear()
    localStorage.setItem('openaxe:factory-setup-dismissed', '1')
    localStorage.setItem('openaxe:onboarding-dismissed', '1')
  })
  await page.goto('/')
})

async function openTheory(page: Page) {
  await page
    .getByRole('dialog', { name: 'Power on' })
    .getByRole('button', { name: 'Power on' })
    .click()
  await expect(page.getByRole('button', { name: 'Power off' })).toBeVisible({ timeout: 30000 })
  await page
    .getByRole('navigation', { name: 'Views' })
    .getByRole('button', { name: 'THEORY' })
    .click()
  await expect(page.getByRole('toolbar', { name: 'Theory toolbar' })).toBeVisible()
}

/** On a narrow screen the mode's controls sit in a drawer: open it first. */
async function controls(page: Page) {
  const show = page.getByRole('button', { name: 'Show theory controls' })
  if (await show.isVisible()) await show.click()
  return page.locator('#theory-controls')
}

/** Closes the controls drawer when it is one (narrow screens). */
async function closeControls(page: Page) {
  const close = page.getByRole('button', { name: 'Close Theory controls' })
  if (await close.isVisible()) await close.click()
}

test('THEORY: generates a backing track and opens it in Tabs, then again from the library', async ({
  page,
}) => {
  await openTheory(page)
  await page.getByRole('radio', { name: 'Progressions' }).click()
  await expect(page.getByText('Backing track', { exact: true })).toBeVisible()

  const side = await controls(page)
  await side.getByRole('button', { name: 'Generate backing track' }).click()
  const nav = page.getByRole('navigation', { name: 'Views' })
  await expect(nav.getByRole('button', { name: 'TABS' })).toHaveAttribute('aria-current', 'page')
  const workspace = page.getByRole('toolbar', { name: 'Tab workspace controls' })
  await expect(workspace.getByText(/backing/i).first()).toBeVisible({ timeout: 20000 })

  // Back in Theory, the item is in the library; opening it returns to Tabs.
  await nav.getByRole('button', { name: 'THEORY' }).click()
  await closeControls(page)
  const showLibrary = page.getByRole('button', { name: 'Show library' })
  if (await showLibrary.isVisible()) await showLibrary.click()
  await page
    .getByRole('button', { name: /^(?!(Un)?favourite ).*backing ·/i })
    .first()
    .click()
  await expect(nav.getByRole('button', { name: 'TABS' })).toHaveAttribute('aria-current', 'page')
  await expect(workspace.getByText(/backing/i).first()).toBeVisible({ timeout: 20000 })
})

test('THEORY: the reference sheet renders in all 12 keys', async ({ page }) => {
  await openTheory(page)
  await page.getByRole('radio', { name: 'Sheet' }).click()
  const side = await controls(page)
  const keys = side.getByRole('group', { name: /^(Key|Root note)$/ }).getByRole('button')
  await expect(keys).toHaveCount(12)
  const frame = page.locator('iframe[title="Reference sheet preview"]')
  // Read the rendered sheet through the same-origin contentDocument from the
  // parent page, not frameLocator: Playwright's Firefox driver loses a srcdoc
  // frame that re-navigates on every click, and an in-frame expect then hangs
  // until the test timeout (never its own) at a random key.
  const rendered = () =>
    frame.evaluate((el: HTMLIFrameElement) => {
      const doc = el.contentDocument
      return {
        title: doc?.querySelector('h1')?.textContent ?? '',
        cells: doc?.querySelectorAll('.grid > *').length ?? 0,
      }
    })
  for (let i = 0; i < 12; i++) {
    const key = keys.nth(i)
    await key.click()
    await expect(key).toHaveAttribute('aria-pressed', 'true')
    const label = (await key.textContent())!.trim()
    await expect.poll(rendered).toEqual({
      title: expect.stringMatching(new RegExp(`^${label} `)),
      cells: expect.any(Number),
    })
    expect((await rendered()).cells).toBeGreaterThan(0)
  }
})
