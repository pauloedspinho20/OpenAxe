import { test, expect, type Page } from '@playwright/test'

/**
 * The Mono Synth's UI (issue #595): it is in the palette, its main panel keeps
 * only the controls you reach for while playing, and everything else - plus
 * a live pitch-tracking readout - is in its details dialog.
 */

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
  await page.addInitScript(() => {
    if (sessionStorage.getItem('__openaxe_e2e_init')) return
    sessionStorage.setItem('__openaxe_e2e_init', '1')
    localStorage.clear()
    localStorage.setItem('openaxe:factory-setup-dismissed', '1')
    localStorage.setItem('openaxe:onboarding-dismissed', '1')
  })
  await page.goto('/')
})

test('the Mono Synth is in the palette, with a short panel and a full details dialog', async ({
  page,
}) => {
  await powerOn(page)
  await page.getByRole('button', { name: 'Add a block at row 1, column 4' }).click()
  await page.getByRole('menuitem', { name: 'Mono Synth', exact: true }).click()
  const card = page.getByRole('button', {
    name: 'Mono Synth block - click or Enter to edit, arrow keys to move',
  })
  await expect(card).toBeVisible()
  await card.click()

  // Main panel: the playing controls only.
  for (const label of ['Cutoff', 'Emphasis', 'Contour', 'Glide', 'Blend', 'Level']) {
    await expect(page.getByRole('slider', { name: label, exact: true }).first()).toBeVisible()
  }
  await expect(page.getByRole('combobox', { name: 'Play From' }).first()).toBeVisible()
  await expect(page.getByRole('slider', { name: 'Filter Attack' })).toHaveCount(0)
  await expect(page.getByRole('combobox', { name: 'Osc 1 Wave' })).toHaveCount(0)

  // Details dialog: every section, and the tracking readout.
  await page.getByRole('button', { name: 'Effect Details' }).first().click()
  const dialog = page.getByRole('dialog')
  for (const section of ['Play', 'Oscillators', 'Mixer', 'Filter', 'Contours', 'Modulation']) {
    await expect(dialog.getByText(section, { exact: true })).toBeVisible()
  }
  await expect(dialog.getByRole('slider', { name: 'Filter Attack' })).toBeVisible()
  await expect(dialog.getByRole('status', { name: 'Pitch tracking' })).toBeVisible()

  // A selector reaches the engine without errors, and the readout's worklet
  // query answers (no input signal here, so it shows no note).
  const errors: string[] = []
  page.on('console', (m) => {
    if (m.type() === 'warning' || m.type() === 'error') errors.push(m.text())
  })
  const wave = dialog.getByRole('combobox', { name: 'Osc 1 Wave' })
  await wave.click()
  await page.getByRole('option', { name: 'Square' }).click()
  await expect(wave).toHaveText(/Square/)
  await expect(dialog.getByLabel('Tracked note')).toHaveText('—')
  await page.waitForTimeout(300)
  expect(errors.filter((e) => /setSynthConfig|synthTracking/.test(e))).toEqual([])
})
