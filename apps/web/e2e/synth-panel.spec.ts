import { test, expect, type Page } from '@playwright/test'

/**
 * The Synth block's UI (issues #595, #596): it is in the palette as "Synth",
 * its main panel keeps the playing controls, and its details dialog organizes
 * all 47 controls into a signal-flow console with per-block factory and user
 * presets.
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

test('Synth is in the palette as Synth, with block presets and the structured signal-flow details dialog', async ({
  page,
  isMobile,
}) => {
  await powerOn(page)
  await page.getByRole('button', { name: 'Add a block at row 1, column 6' }).click()
  await page.getByRole('menuitem', { name: 'Synth', exact: true }).click()
  const card = page.getByRole('button', {
    name: 'Synth block - click or Enter to edit, arrow keys to move',
  })
  await expect(card).toBeVisible()
  await card.click()

  // Main panel: the playing controls only; block presets live in Effect Details.
  for (const label of ['Cutoff', 'Emphasis', 'Contour', 'Glide', 'Blend', 'Level']) {
    await expect(page.getByRole('slider', { name: label, exact: true }).first()).toBeVisible()
  }
  await expect(page.getByRole('combobox', { name: 'Play From' }).first()).toBeVisible()
  await expect(page.getByRole('combobox', { name: 'Block preset' })).toHaveCount(0)
  // Play From comes after the knobs, its label level with theirs (phones wrap them in a sheet).
  if (!isMobile) {
    const labelBox = async (text: string) =>
      (await page
        .locator('[data-tour="block-inspector"]')
        .getByText(text, { exact: true })
        .boundingBox())!
    const playFrom = await labelBox('Play From')
    const level = await labelBox('Level')
    expect(playFrom.x).toBeGreaterThan(level.x + level.width)
    expect(Math.abs(playFrom.y + playFrom.height - (level.y + level.height))).toBeLessThanOrEqual(2)
  }
  await expect(page.getByRole('slider', { name: 'Filter Attack' })).toHaveCount(0)
  await expect(page.getByRole('combobox', { name: 'Osc 1 Wave' })).toHaveCount(0)

  // Details dialog: Synth Details title, preset bar, signal-flow sections, and tracking readout.
  await page.getByRole('button', { name: 'Effect Details' }).first().click()
  const dialog = page.getByRole('dialog', { name: 'Synth Details' })
  await expect(dialog).toBeVisible()
  for (const section of [
    'Note Source',
    'Voice',
    'Osc 1',
    'Osc 2',
    'Osc 3',
    'Noise & Input',
    'Filter',
    'Contours',
    'Modulation',
    'Output',
  ]) {
    await expect(dialog.getByRole('heading', { name: section, exact: true })).toBeVisible()
  }
  await expect(
    dialog.getByRole('group', { name: 'Filter contour' }).getByRole('slider', { name: 'Attack' }),
  ).toBeVisible()
  await expect(dialog.getByRole('switch', { name: 'Release' })).toBeVisible()
  await expect(dialog.getByRole('switch', { name: 'To Filter' })).toBeVisible()
  await expect(dialog.getByRole('status', { name: 'Pitch tracking' })).toBeVisible()

  // Load a factory patch via the block preset selector and verify engine config & no console errors.
  const errors: string[] = []
  page.on('console', (m) => {
    if (m.type() === 'warning' || m.type() === 'error') errors.push(m.text())
  })

  const presetSelect = dialog.getByRole('combobox', { name: 'Block preset' })
  await presetSelect.click()
  await page.getByRole('option', { name: 'Synth Bass (Oct −1)' }).click()
  await expect(presetSelect).toHaveText(/Synth Bass/)
  await expect(dialog.getByRole('combobox', { name: 'Octave' })).toHaveText('−1')

  // Tweak Osc 1 Wave -> preset becomes modified -> Save as user block preset.
  const wave = dialog.getByRole('combobox', { name: 'Osc 1 Wave' })
  await wave.click()
  await page.getByRole('option', { name: 'Square' }).click()
  await expect(wave).toHaveText(/Square/)
  await expect(dialog.getByRole('button', { name: 'Revert' })).toBeVisible()

  await dialog.getByRole('button', { name: 'SAVE AS' }).click()
  await dialog.getByRole('textbox', { name: 'Block preset name' }).fill('Custom Square Bass')
  await dialog.getByRole('button', { name: 'Save', exact: true }).click()
  await expect(presetSelect).toHaveText(/Custom Square Bass/)

  await expect(dialog.getByLabel('Tracked note')).toHaveText('—')
  await page.waitForTimeout(300)
  expect(errors.filter((e) => /setSynthConfig|synthTracking/.test(e))).toEqual([])
})

for (const kind of ['Synth', 'P-Synth', 'FM Synth']) {
  test(`every ${kind} control fits a 1280 x 720 screen without scrolling`, async ({
    page,
    isMobile,
  }) => {
    test.skip(isMobile, 'phones scroll the sheet')
    await page.setViewportSize({ width: 1280, height: 720 })
    await powerOn(page)
    await page.getByRole('button', { name: 'Add a block at row 1, column 6' }).click()
    await page.getByRole('menuitem', { name: kind, exact: true }).click()
    await page.getByRole('button', { name: new RegExp(`^${kind} block - click`) }).click()
    await page.getByRole('button', { name: 'Effect Details' }).first().click()
    const dialog = page.getByRole('dialog', { name: `${kind} Details` })
    await expect(dialog.getByRole('heading', { name: 'Output', exact: true })).toBeVisible()
    const controls = dialog.locator('[role=slider], [role=switch], [role=combobox], button')
    expect(await controls.count()).toBeGreaterThan(45)
    for (const control of await controls.all()) await expect(control).toBeInViewport({ ratio: 1 })
    if (kind !== 'FM Synth') return
    await dialog.getByRole('tab', { name: 'Edit' }).click()
    await expect(dialog.getByRole('heading', { name: 'Operator 1', exact: true })).toBeVisible()
    for (const control of await controls.all()) await expect(control).toBeInViewport({ ratio: 1 })
  })
}
