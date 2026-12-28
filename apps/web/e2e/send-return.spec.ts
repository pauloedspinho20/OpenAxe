import { test, expect, type Page } from '@playwright/test'

/** wasm engine init + AudioWorklet registration - generous under parallel cross-browser load. */
const POWER_ON_TIMEOUT = 30000

async function powerOn(page: Page) {
  await page
    .getByRole('dialog', { name: 'Power on' })
    .getByRole('button', { name: 'Power on' })
    .click()
  await expect(page.getByRole('button', { name: 'Power off' })).toBeVisible({
    timeout: POWER_ON_TIMEOUT,
  })
}

test.beforeEach(async ({ page }) => {
  // Each test runs in a fresh BrowserContext (empty IndexedDB + localStorage).
  // Seed dismissal flags before first app boot instead of goto -> deleteDatabase
  // -> reload, which wastes ~2-4s and can race IndexedDB's onblocked handler
  // (see stability-regression.spec.ts).
  await page.addInitScript(() => {
    if (sessionStorage.getItem('__openaxe_e2e_init')) return
    sessionStorage.setItem('__openaxe_e2e_init', '1')
    localStorage.clear()
    // Established-session markers: keep the first-run factory dialog and
    // onboarding tour from appearing during this test.
    localStorage.setItem('openaxe:factory-setup-dismissed', '1')
    localStorage.setItem('openaxe:onboarding-dismissed', '1')
  })
  await page.goto('/')
})

const card = (page: Page, label: string) =>
  page.getByRole('button', { name: `${label} block - click or Enter to edit, arrow keys to move` })

/**
 * Send/Return relays (issue #274, #566): one Send and one Return kind, any
 * number of each, linked through a select. Placing a Send then a Return links
 * them automatically; a second Send numbers both ("Send 1", "Send 2"); the
 * Return's select re-points it. Everything routes through the rebuilt WASM
 * core (openaxe_set_relay_link). The audio hop itself is verified by core's
 * CTest suite; this covers the real-browser placement, numbering and select.
 */
test('places numbered Sends/Returns and links them through the select', async ({ page }) => {
  await powerOn(page)

  // The second starter preset occupies row 1 columns 1-2; column 3+ is free.
  await page.getByRole('button', { name: 'Next preset' }).click()
  await expect(card(page, 'Reverb')).toHaveCount(0)
  await page.getByRole('button', { name: 'Add a block at row 1, column 4' }).click()
  await page.getByRole('menuitem', { name: 'Send', exact: true }).click()
  await expect(card(page, 'Send')).toBeVisible()

  await page.getByRole('button', { name: 'Add a block at row 1, column 6' }).click()
  await page.getByRole('menuitem', { name: 'Return', exact: true }).click()
  await expect(card(page, 'Return')).toBeVisible()

  // A second Send is allowed now, and numbers both Sends.
  await page.getByRole('button', { name: 'Add a block at row 2, column 4' }).click()
  await page.getByRole('menuitem', { name: 'Send', exact: true }).click()
  await expect(card(page, 'Send 1')).toBeVisible()
  await expect(card(page, 'Send 2')).toBeVisible()

  // The Return auto-linked to the only Send at the time (Send 1); re-point it.
  await card(page, 'Return').click()
  const combo = page.getByRole('combobox', { name: 'Receives from' })
  await expect(combo).toHaveText(/Send 1/)
  await combo.click()
  await page.getByRole('option', { name: 'Send 2' }).click()
  await expect(combo).toHaveText(/Send 2/)
  // Its one knob is the trim on what comes back (Phase 5). The browser's fake
  // devices are stereo, so no interface channels are listed.
  await expect(page.getByText('Trim', { exact: true }).first()).toBeVisible()
  await combo.click()
  await expect(page.getByRole('option', { name: /Interface/ })).toHaveCount(0)
  await page.keyboard.press('Escape')
})

/** A gate can listen to a Send instead of its own input (issue #723), and lets go when it is removed. */
test('keys a gate from a Send', async ({ page }) => {
  await powerOn(page)
  await page.getByRole('button', { name: 'Next preset' }).click()
  await expect(card(page, 'Reverb')).toHaveCount(0)
  await page.getByRole('button', { name: 'Add a block at row 2, column 4' }).click()
  await page.getByRole('menuitem', { name: 'Send', exact: true }).click()
  await page.getByRole('button', { name: 'Add a block at row 1, column 6' }).click()
  await page.getByRole('menuitem', { name: 'Gate', exact: true }).click()

  await card(page, 'Gate').click()
  await page.getByRole('button', { name: 'Effect Details' }).click()
  const key = page.getByRole('combobox', { name: 'Key' })
  await expect(key).toHaveText(/Own input/)
  await key.click()
  await page.getByRole('option', { name: 'Send', exact: true }).click()
  await expect(key).toHaveText(/Send/)
  await page
    .getByRole('dialog', { name: 'Gate Details' })
    .getByRole('button', { name: 'Close' })
    .first()
    .click()

  await card(page, 'Send').click()
  await expect(page.getByText('Key for Gate')).toBeVisible()
})
