import { test, expect, type Page } from '@playwright/test'

/** Presets with eight scenes (issue #712), behind the development-only switch. */
test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => {
    if (sessionStorage.getItem('__openaxe_e2e_init')) return
    sessionStorage.setItem('__openaxe_e2e_init', '1')
    localStorage.clear()
    localStorage.setItem('openaxe:factory-setup-dismissed', '1')
    localStorage.setItem('openaxe:onboarding-dismissed', '1')
  })
})

async function powerOn(page: Page) {
  await page
    .getByRole('dialog', { name: 'Power on' })
    .getByRole('button', { name: 'Power on' })
    .click()
  await expect(page.getByRole('button', { name: 'Power off' })).toBeVisible({ timeout: 30000 })
}

const bar = (page: Page) => page.getByRole('group', { name: 'Preset scenes' })
const chorus = (page: Page) => page.getByRole('button', { name: /^Chorus block/ })

test('is hidden without the switch', async ({ page }) => {
  await page.goto('/')
  await powerOn(page)
  await expect(bar(page)).toHaveCount(0)
})

test('keeps, names and saves settings per scene', async ({ page }) => {
  const problems: string[] = []
  page.on('console', (m) => {
    if (/\[rig\]|\[bindGraphRig\]|staged apply failed/.test(m.text())) problems.push(m.text())
  })
  await page.goto('/?preset-scenes=1')
  await powerOn(page)

  await page.getByRole('button', { name: 'Add a block at row 1, column 5' }).click()
  await page.getByRole('menuitem', { name: 'Chorus', exact: true }).click()
  await chorus(page).click()
  const mix = page.getByRole('slider', { name: 'Mix', exact: true })
  await mix.press('End')
  const inFirst = await mix.getAttribute('aria-valuenow')

  await bar(page).getByRole('button', { name: '2 Scene 2' }).click()
  await expect(mix).not.toHaveAttribute('aria-valuenow', inFirst!)
  await bar(page).getByRole('button', { name: '2 Scene 2' }).click({ button: 'right' })
  await page.getByRole('menuitem', { name: 'Name, colour and level' }).click()
  await page.getByRole('textbox', { name: 'Scene name' }).fill('Lead')
  await page.getByRole('button', { name: 'blue', exact: true }).click()
  await page.getByRole('button', { name: 'Done' }).click()

  await bar(page).getByRole('button', { name: '1 Scene 1' }).click()
  await expect(mix).toHaveAttribute('aria-valuenow', inFirst!)
  await page.getByRole('button', { name: 'SAVE', exact: true }).click()
  await expect(page.getByText(/^Saved changes to/)).toBeVisible()

  await page.reload()
  await powerOn(page)
  await expect(bar(page).getByRole('button', { name: '2 Lead' })).toBeVisible()
  await chorus(page).click()
  await expect(mix).toHaveAttribute('aria-valuenow', inFirst!)
  await bar(page).getByRole('button', { name: '2 Lead' }).click()
  await expect(mix).not.toHaveAttribute('aria-valuenow', inFirst!)
  // A scene change alone is nothing to save.
  await expect(page.getByRole('button', { name: 'SAVE', exact: true })).toBeDisabled()
  expect(problems).toEqual([])

  if (process.env.SCENE_SHOTS) {
    await page.screenshot({ path: `${process.env.SCENE_SHOTS}/scenes-desktop.png` })
    await page.setViewportSize({ width: 390, height: 844 })
    await page.screenshot({ path: `${process.env.SCENE_SHOTS}/scenes-phone.png` })
  }
})

test("copies a block's settings to other scenes, and keys change scene", async ({ page }) => {
  await page.goto('/?preset-scenes=1')
  await powerOn(page)
  await page.getByRole('button', { name: 'Add a block at row 1, column 5' }).click()
  await page.getByRole('menuitem', { name: 'Chorus', exact: true }).click()
  await chorus(page).click()
  const mix = page.getByRole('slider', { name: 'Mix', exact: true })
  await mix.press('End')
  const copied = await mix.getAttribute('aria-valuenow')

  await chorus(page).click({ button: 'right' })
  await page.getByRole('menuitem', { name: 'Copy settings to scenes' }).click()
  const dialog = page.getByRole('dialog', { name: /^Copy Chorus/ })
  await dialog.getByRole('button', { name: 'Scene 3' }).click()
  await dialog.getByRole('button', { name: 'Include bypass' }).click()
  if (process.env.SCENE_SHOTS) {
    await page.screenshot({ path: `${process.env.SCENE_SHOTS}/copy-to-scenes.png` })
  }
  await dialog.getByRole('button', { name: 'Copy', exact: true }).click()
  await expect(dialog).toBeHidden()

  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur())
  await page.keyboard.press('2')
  await expect(mix).not.toHaveAttribute('aria-valuenow', copied!)
  await page.keyboard.press('3')
  await expect(mix).toHaveAttribute('aria-valuenow', copied!)

  await chorus(page).click({ button: 'right' })
  await page.getByRole('menuitem', { name: 'Remove block' }).click()
  await expect(page.getByText('It was also on in Scene 1.')).toBeVisible()
})
