import { test, expect, type Page } from '@playwright/test'

/**
 * The grid must work before audio runs: no output device, autoplay blocked, or
 * another app holding the interface. resume() then never settles and the rig
 * worklet never processes. CI's Firefox has always been in that state; these
 * tests put every browser in it.
 */
test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => {
    localStorage.setItem('openaxe:factory-setup-dismissed', '1')
    localStorage.setItem('openaxe:onboarding-dismissed', '1')
    const RealContext = window.AudioContext
    window.AudioContext = class extends RealContext {
      constructor(options?: AudioContextOptions) {
        super(options)
        void super.suspend()
      }
      override resume(): Promise<void> {
        return new Promise(() => {})
      }
    }
  })
})

const block = (page: Page, label: string) =>
  page.getByRole('button', { name: `${label} block - click or Enter to edit, arrow keys to move` })

test('switches presets at once and keeps a block added afterwards', async ({ page, isMobile }) => {
  test.skip(isMobile, 'the add buttons on empty cells are desktop only')
  const problems: string[] = []
  page.on('console', (m) => {
    if (/\[rig\]|\[bindGraphRig\]|\[presets\]/.test(m.text())) problems.push(m.text())
  })
  await page.goto('/')
  await page
    .getByRole('dialog', { name: 'Power on' })
    .getByRole('button', { name: 'Power on' })
    .click()
  await expect(page.getByRole('button', { name: 'Power off' })).toBeVisible({ timeout: 30000 })

  // The boot restore was the first switch; these are the second and third.
  const scenes = page.getByRole('group', { name: 'Preset scenes' })
  await page.getByRole('button', { name: 'Next preset' }).click()
  await expect(scenes.getByRole('button', { name: '1 Flat' })).toBeVisible()
  await page.getByRole('button', { name: 'Previous preset' }).click()
  await expect(block(page, 'Reverb')).toBeVisible()

  await page.getByRole('button', { name: 'Add a block at row 1, column 6' }).click()
  await page.getByRole('menuitem', { name: 'Phaser' }).click()
  await expect(block(page, 'Phaser')).toBeVisible()
  // Longer than a stuck switch took to give up and rebuild the rig (3 s).
  await page.waitForTimeout(3500)
  await expect(block(page, 'Phaser')).toBeVisible()
  await expect(block(page, 'Reverb')).toBeVisible()
  expect(problems).toEqual([])
})
