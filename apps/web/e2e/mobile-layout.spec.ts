import { test, expect, type Page } from '@playwright/test'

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

test.beforeEach(async ({ page }, testInfo) => {
  test.skip(
    testInfo.project.name !== 'chromium-mobile',
    'Mobile layout checks run under chromium-mobile',
  )

  await page.goto('/')
  await page.evaluate(async () => {
    localStorage.clear()
    localStorage.setItem('openaxe:factory-setup-dismissed', '1')
    const dbs = await indexedDB.databases()
    await Promise.all(
      dbs
        .filter((db): db is { name: string } => !!db.name)
        .map(
          (db) =>
            new Promise((resolve) => {
              const req = indexedDB.deleteDatabase(db.name)
              req.onsuccess = req.onerror = req.onblocked = () => resolve(undefined)
            }),
        ),
    )
  })
  await page.reload()
  const onboardingClose = page.getByRole('button', { name: "Let's go" })
  if (await onboardingClose.isVisible().catch(() => false)) {
    await onboardingClose.click()
  }
})

for (const viewport of [
  { name: 'small phone (375x812)', width: 375, height: 812 },
  { name: 'standard phone (412x915)', width: 412, height: 915 },
]) {
  test(`mobile CSS foundation and zero root overflow on ${viewport.name}`, async ({ page }) => {
    await page.setViewportSize({ width: viewport.width, height: viewport.height })

    const gate = page.getByRole('dialog', { name: 'Power on' })
    await expect(gate).toBeVisible()

    const audit = await page.evaluate(() => {
      const rootStyle = getComputedStyle(document.documentElement)
      const tokens = {
        mobileTopbarH: rootStyle.getPropertyValue('--mobile-topbar-h').trim(),
        mobileTabbarH: rootStyle.getPropertyValue('--mobile-tabbar-h').trim(),
        sheetRadius: rootStyle.getPropertyValue('--sheet-radius').trim(),
        targetMin: rootStyle.getPropertyValue('--target-min').trim(),
      }

      let unresolvedMediaVarCount = 0
      for (const sheet of Array.from(document.styleSheets)) {
        try {
          for (const rule of Array.from(sheet.cssRules)) {
            if (rule.cssText.includes('@media') && rule.cssText.includes('var(--mw-')) {
              unresolvedMediaVarCount++
            }
          }
        } catch {
          // Cross-origin stylesheet if any
        }
      }

      return {
        scrollWidth: document.documentElement.scrollWidth,
        innerWidth: window.innerWidth,
        tokens,
        unresolvedMediaVarCount,
      }
    })

    expect(audit.scrollWidth).toBeLessThanOrEqual(audit.innerWidth)
    expect(audit.tokens).toEqual({
      mobileTopbarH: '48px',
      mobileTabbarH: '56px',
      sheetRadius: '16px',
      targetMin: '44px',
    })
    expect(audit.unresolvedMediaVarCount).toBe(0)
  })

  test(`mobile shell top bar and bottom tab bar work cleanly on ${viewport.name}`, async ({
    page,
  }) => {
    await page.setViewportSize({ width: viewport.width, height: viewport.height })
    await powerOn(page)

    const headerBox = await page.locator('header').boundingBox()
    expect(headerBox).not.toBeNull()
    expect(headerBox!.height).toBeLessThanOrEqual(60)

    const tabBar = page.getByTestId('mobile-tab-bar')
    await expect(tabBar).toBeVisible()
    const tabBarBox = await tabBar.boundingBox()
    expect(tabBarBox).not.toBeNull()
    expect(Math.abs(tabBarBox!.y + tabBarBox!.height - viewport.height)).toBeLessThanOrEqual(2)

    for (const label of ['LEARN', 'VISUALS', 'RIG'] as const) {
      const tab = tabBar.getByRole('button', { name: label })
      await tab.click()
      await expect(tab).toHaveAttribute('aria-current', 'page')
      const dims = await page.evaluate(() => ({
        scrollWidth: document.documentElement.scrollWidth,
        innerWidth: window.innerWidth,
      }))
      expect(dims.scrollWidth).toBeLessThanOrEqual(viewport.width)
      expect(dims.innerWidth).toBeLessThanOrEqual(viewport.width)
    }
  })
}

test('powers on without root overflow and syncs theme-color meta tag via Tools sheet', async ({
  page,
}) => {
  await page.setViewportSize({ width: 412, height: 915 })
  await powerOn(page)

  const overflowAfterPowerOn = await page.evaluate(() => ({
    scrollWidth: document.documentElement.scrollWidth,
    innerWidth: window.innerWidth,
  }))
  expect(overflowAfterPowerOn.scrollWidth).toBeLessThanOrEqual(412)
  expect(overflowAfterPowerOn.innerWidth).toBeLessThanOrEqual(412)

  const themeMeta = page.locator('meta[name="theme-color"]')
  await expect(themeMeta).toHaveAttribute('content', '#101010')

  await page.getByRole('button', { name: 'Tools & settings' }).click()
  const toolsDialog = page.getByRole('dialog', { name: 'Tools & settings' })
  await expect(toolsDialog).toBeVisible()

  const themeToggle = toolsDialog.getByRole('switch', { name: 'Theme' })
  await themeToggle.click()
  await expect(themeMeta).toHaveAttribute('content', '#e7e2d6')

  await themeToggle.click()
  await expect(themeMeta).toHaveAttribute('content', '#101010')

  await toolsDialog.getByRole('button', { name: 'Close' }).click()
  await expect(toolsDialog).not.toBeVisible()
})

test('RIG view uses horizontal pedalboard, 1-row SceneBar, and docked inspector sheet', async ({
  page,
}) => {
  await page.setViewportSize({ width: 375, height: 812 })
  await powerOn(page)

  // Horizontal pedalboard (non-transposed) with mobile toolbar
  const grid = page.locator('[data-grid-bounds]')
  await expect(grid).toHaveAttribute('data-transposed', 'false')
  await expect(page.getByRole('toolbar', { name: 'Pedalboard actions' })).toBeVisible()

  // Tapping a block opens the docked bottom-sheet inspector
  const compCard = page.getByRole('button', { name: /Comp block/ })
  await compCard.tap()
  const inspector = page.getByRole('dialog', { name: 'Comp inspector' })
  await expect(inspector).toBeVisible()
  await expect(inspector.getByRole('slider', { name: 'Threshold' })).toBeVisible()

  await inspector.getByRole('button', { name: 'Close' }).click()
  await expect(inspector).not.toBeVisible()

  // Tapping active scene slot opens the slot actions BottomSheet
  const activeSlot = page.getByRole('button', { name: /Slot 1.*tap for slot actions/ })
  await activeSlot.tap()
  const slotSheet = page.getByRole('dialog', { name: /Slot 1 —/ })
  await expect(slotSheet).toBeVisible()
  await expect(slotSheet.getByRole('button', { name: 'Pick preset…' })).toBeVisible()
  await slotSheet.getByRole('button', { name: 'Close' }).click()
  await expect(slotSheet).not.toBeVisible()

  const dims = await page.evaluate(() => ({
    scrollWidth: document.documentElement.scrollWidth,
    innerWidth: window.innerWidth,
  }))
  expect(dims.scrollWidth).toBeLessThanOrEqual(375)
  expect(dims.innerWidth).toBeLessThanOrEqual(375)
})
