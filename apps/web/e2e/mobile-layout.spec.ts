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

  await page.addInitScript(() => {
    localStorage.setItem('openaxe:factory-setup-dismissed', '1')
    localStorage.setItem('openaxe:onboarding-dismissed', '1')
    // mobile-layout checks responsive layout and docked sheets, not software
    // WebGL2/WebGPU shader compilation (which can starve headless CI workers).
    const origGetContext = HTMLCanvasElement.prototype.getContext
    HTMLCanvasElement.prototype.getContext = function (
      this: HTMLCanvasElement,
      type: string,
      ...args: unknown[]
    ) {
      if (type === 'webgl2' || type === 'webgl' || type === 'webgpu') return null
      return origGetContext.call(this, type, ...(args as [unknown]))
    } as typeof origGetContext
  })
  await page.goto('/')
})

for (const viewport of [
  { name: 'small phone (375x812)', width: 375, height: 812 },
  { name: 'standard phone (412x915)', width: 412, height: 915 },
  { name: 'tablet (820x1024)', width: 820, height: 1024 },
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
    await expect(page.locator('header').getByRole('button', { name: 'Metro' })).toBeVisible()

    const tabBar = page.getByTestId('mobile-tab-bar')
    await expect(tabBar).toBeVisible()
    const tabBarBox = await tabBar.boundingBox()
    expect(tabBarBox).not.toBeNull()
    expect(Math.abs(tabBarBox!.y + tabBarBox!.height - viewport.height)).toBeLessThanOrEqual(2)

    for (const label of ['THEORY', 'TABS', 'PLAYER', 'VISUALS', 'RIG'] as const) {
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

    if (viewport.width > 640) {
      const compCard = page.getByRole('button', { name: /Comp block/ })
      const compBox = await compCard.boundingBox()
      expect(compBox).not.toBeNull()
      expect(compBox!.width).toBeGreaterThanOrEqual(80)
      expect(compBox!.height).toBeGreaterThanOrEqual(80)
      await expect(compCard.getByText('Comp')).toBeVisible()
    }
  })
}

test('switches back to desktop shell above the --mw-lg (920px) mobile breakpoint', async ({
  page,
}) => {
  await page.setViewportSize({ width: 960, height: 800 })
  await powerOn(page)
  await expect(page.getByTestId('mobile-tab-bar')).toHaveCount(0)
})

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

test('RIG fits the whole grid on one screen, with the inspector docked below it', async ({
  page,
}) => {
  await page.setViewportSize({ width: 375, height: 812 })
  await powerOn(page)

  // Vertical pedalboard (transposed) with IN on top, 10x4 grid, and OUT on bottom
  const grid = page.locator('[data-grid-bounds]')
  await expect(grid).toHaveAttribute('data-transposed', 'true')
  await expect(page.getByRole('toolbar', { name: 'Pedalboard actions' })).toHaveCount(0)

  const inBox = await page.getByRole('button', { name: 'INPUT', exact: true }).boundingBox()
  const gridBox = await grid.boundingBox()
  const outBox = await page.getByRole('button', { name: 'OUTPUT', exact: true }).boundingBox()
  expect(inBox).not.toBeNull()
  expect(gridBox).not.toBeNull()
  expect(outBox).not.toBeNull()
  expect(inBox!.y).toBeLessThan(gridBox!.y)
  expect(outBox!.y).toBeGreaterThan(gridBox!.y)

  // All forty cells are between the rails, without scrolling the page
  await expect(grid.locator(':scope > *')).toHaveCount(40)
  const fit = await page.evaluate(() => {
    const outRail = document.querySelector('[data-tour="rail-output"]')!.getBoundingClientRect()
    const tabs = document.querySelector('[data-testid="mobile-tab-bar"]')!.getBoundingClientRect()
    return {
      belowTabs: outRail.bottom - tabs.top,
      page: document.documentElement.scrollHeight - window.innerHeight,
    }
  })
  expect(fit.belowTabs).toBeLessThanOrEqual(0)
  expect(fit.page).toBeLessThanOrEqual(0)

  // A card has its name and a full-size on/off button; tapping it opens the docked inspector
  const compCard = page.getByRole('button', { name: /Comp block/ })
  await expect(compCard.getByText('Comp')).toBeVisible()
  const power = await page.getByRole('button', { name: 'Bypass Comp' }).boundingBox()
  expect(power).not.toBeNull()
  expect(power!.width).toBeGreaterThanOrEqual(43.5)
  expect(power!.height).toBeGreaterThanOrEqual(43.5)
  // Even right beside that button, which phone browsers would snap a tap to
  const comp = (await compCard.boundingBox())!
  await page.touchscreen.tap(power!.x - 3, comp.y + comp.height / 2)
  const inspector = page.getByRole('dialog', { name: 'Comp inspector' })
  await expect(inspector).toBeVisible()
  await expect(inspector.getByRole('slider', { name: 'Threshold' })).toBeVisible()
  const sheetTop = (await inspector.boundingBox())!.y
  const cardBox = (await compCard.boundingBox())!
  expect(cardBox.y + cardBox.height).toBeLessThanOrEqual(sheetTop)

  await inspector.getByRole('button', { name: 'Close' }).click()
  await expect(inspector).not.toBeVisible()

  // The eight scenes are one row, and the scene's actions open from EDIT
  const sceneBar = page.getByRole('group', { name: 'Preset scenes' })
  const tops = await sceneBar
    .getByRole('button', { name: /^[1-8] / })
    .evaluateAll((all) => all.map((b) => Math.round(b.getBoundingClientRect().top)))
  expect(tops).toHaveLength(8)
  expect(new Set(tops).size).toBe(1)
  await sceneBar.getByRole('button', { name: /^Edit / }).tap()
  const rename = page.getByRole('menuitem', { name: 'Name and level' })
  await expect(rename).toBeVisible()
  await rename.tap()
  const sceneSheet = page.getByRole('dialog', { name: 'Scene 1' })
  await expect(sceneSheet.getByRole('textbox', { name: 'Scene name' })).toBeVisible()
  await sceneSheet.getByRole('button', { name: 'Done' }).click()
  await expect(sceneSheet).not.toBeVisible()

  const dims = await page.evaluate(() => ({
    scrollWidth: document.documentElement.scrollWidth,
    innerWidth: window.innerWidth,
  }))
  expect(dims.scrollWidth).toBeLessThanOrEqual(375)
  expect(dims.innerWidth).toBeLessThanOrEqual(375)
})

test('on a phone, holding a block drags, swaps or removes it, and cables are edited by tap', async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await powerOn(page)
  const cdp = await page.context().newCDPSession(page)
  const touch = (type: 'touchStart' | 'touchMove' | 'touchEnd', x = 0, y = 0) =>
    cdp.send('Input.dispatchTouchEvent', {
      type,
      touchPoints: type === 'touchEnd' ? [] : [{ x, y }],
    })
  const at = async (locator: ReturnType<Page['locator']>) => {
    const box = (await locator.boundingBox())!
    return { x: box.x + box.width / 4, y: box.y + box.height / 2 }
  }
  const card = (kind: string) => page.locator(`[data-tour="block-card"][title="${kind}"]`)
  const hold = async (kind: string) => {
    const from = await at(card(kind))
    await touch('touchStart', from.x, from.y)
    await expect(page.getByText('Drop here to remove')).toBeVisible()
    return from
  }
  const drag = async (kind: string, target: ReturnType<Page['locator']>) => {
    const from = await hold(kind)
    const to = await at(target)
    for (let i = 1; i <= 6; i++) {
      await touch(
        'touchMove',
        from.x + ((to.x - from.x) * i) / 6,
        from.y + ((to.y - from.y) * i) / 6,
      )
    }
    await touch('touchEnd')
  }
  const chain = () =>
    page
      .locator('[data-tour="block-card"]')
      .evaluateAll((all) =>
        all
          .sort((a, b) => a.getBoundingClientRect().top - b.getBoundingClientRect().top)
          .map((el) => el.getAttribute('title')),
      )

  await expect.poll(chain).toEqual(['Comp', 'EQ', 'Chorus', 'Delay', 'Reverb'])
  await drag('Comp', page.getByRole('button', { name: 'Add a block at row 1, column 7' }))
  await expect.poll(chain).toEqual(['EQ', 'Chorus', 'Delay', 'Reverb', 'Comp'])
  await drag('EQ', card('Delay'))
  await expect.poll(chain).toEqual(['Delay', 'Chorus', 'EQ', 'Reverb', 'Comp'])
  await drag('Chorus', page.locator('[data-tour="rail-output"]'))
  await expect.poll(chain).toEqual(['Delay', 'EQ', 'Reverb', 'Comp'])

  // Held and let go in place, it opens its actions instead
  await hold('EQ')
  await touch('touchEnd')
  await page.getByRole('dialog', { name: /^EQ/ }).getByRole('button', { name: 'Edit cables' }).tap()
  const bar = page.getByRole('toolbar', { name: 'Edit cables' })
  await expect(bar).toContainText('Tap where EQ goes next')
  const output = page
    .getByRole('toolbar', { name: 'Output cables' })
    .getByRole('button', { name: 'Output' })
  await expect(output).toHaveAttribute('aria-pressed', 'false')
  await output.tap()
  await expect(output).toHaveAttribute('aria-pressed', 'true')
  await bar.getByRole('button', { name: 'Done' }).tap()
  await expect(bar).toHaveCount(0)
})

test('on a phone, SAVE takes the place of the preset arrows once there is something to save', async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await powerOn(page)
  const preset = page.getByRole('group', { name: 'Preset', exact: true })
  await expect(preset.getByRole('button', { name: 'SAVE', exact: true })).toBeHidden()
  await page.getByRole('button', { name: 'Bypass EQ' }).tap()
  await expect(preset.getByRole('button', { name: 'SAVE', exact: true })).toBeEnabled()
})

test('on a phone, buttons are low, and can be tapped a little above and below', async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await powerOn(page)
  const box = (await page.getByRole('button', { name: 'INPUT', exact: true }).boundingBox())!
  expect(box.height).toBeLessThanOrEqual(34)
  await page.touchscreen.tap(box.x + box.width / 2, box.y + box.height + 4)
  await expect(page.getByRole('dialog')).toBeVisible()
})

test.describe('a phone-sized window with a mouse', () => {
  test.use({ hasTouch: false, isMobile: false, viewport: { width: 612, height: 822 } })
  test('keeps the preset and scene names apart, where buttons are lower', async ({ page }) => {
    await powerOn(page)
    const preset = (await page.getByLabel(/^Current preset/).boundingBox())!
    const scene = (await page
      .getByRole('group', { name: 'Preset scenes' })
      .getByText('Clean', { exact: true })
      .boundingBox())!
    expect(scene.y).toBeGreaterThanOrEqual(preset.y + preset.height)
  })
})

test('Phase 4 mobile modals and browsers fit cleanly on small phone (375x812)', async ({
  page,
}) => {
  await page.setViewportSize({ width: 375, height: 812 })

  const assertZeroOverflow = async () => {
    const dims = await page.evaluate(() => ({
      scrollWidth: document.documentElement.scrollWidth,
      innerWidth: window.innerWidth,
    }))
    expect(dims.scrollWidth).toBeLessThanOrEqual(375)
    expect(dims.innerWidth).toBeLessThanOrEqual(375)
  }

  // PowerGate fits cleanly with zero overflow before powering on
  await expect(page.getByRole('dialog', { name: 'Power on' })).toBeVisible()
  await assertZeroOverflow()

  await powerOn(page)

  // TunerDialog opens as a bottom sheet on mobile
  await page.locator('[data-tour="tuner-trigger"]').click()
  const tunerDialog = page.getByRole('dialog', { name: 'Tuner' })
  await expect(tunerDialog).toBeVisible()
  await assertZeroOverflow()
  await tunerDialog.getByRole('button', { name: 'Close' }).click()
  await expect(tunerDialog).not.toBeVisible()

  // SettingsDialog fills mobile viewport cleanly
  await page.getByRole('button', { name: 'Tools & settings' }).click()
  await page
    .getByRole('dialog', { name: 'Tools & settings' })
    .getByRole('button', { name: 'Settings' })
    .click()
  const settingsDialog = page.getByRole('dialog', { name: 'Settings' })
  await expect(settingsDialog).toBeVisible()
  const settingsBox = await settingsDialog.boundingBox()
  expect(settingsBox).not.toBeNull()
  expect(settingsBox!.width).toBeGreaterThanOrEqual(370)
  await assertZeroOverflow()
  await settingsDialog.getByRole('button', { name: 'Close' }).click()
  await expect(settingsDialog).not.toBeVisible()

  // MidiManager fills mobile viewport cleanly
  await page.getByRole('button', { name: 'Tools & settings' }).click()
  await page
    .getByRole('dialog', { name: 'Tools & settings' })
    .getByRole('button', { name: 'MIDI' })
    .click()
  const midiDialog = page.getByRole('dialog', { name: 'MIDI CONTROL' })
  await expect(midiDialog).toBeVisible()
  await assertZeroOverflow()
  await midiDialog.getByRole('button', { name: 'Close' }).click()
  await expect(midiDialog).not.toBeVisible()

  // AboutDialog opens as a sheet cleanly
  await page.getByRole('button', { name: 'Tools & settings' }).click()
  await page
    .getByRole('dialog', { name: 'Tools & settings' })
    .getByRole('button', { name: 'About OpenAxe' })
    .click()
  const aboutDialog = page.getByRole('dialog', { name: 'About OpenAxe' })
  await expect(aboutDialog).toBeVisible()
  await assertZeroOverflow()
  await aboutDialog.getByRole('button', { name: 'Close' }).click()
  await expect(aboutDialog).not.toBeVisible()

  // PresetManager shows mobile filter bar cleanly
  await page.getByRole('button', { name: 'PRESETS', exact: true }).click()
  const presetsDialog = page.getByRole('dialog', { name: 'PRESETS' })
  await expect(presetsDialog).toBeVisible()
  await expect(presetsDialog.getByPlaceholder('Filter presets')).toBeVisible()
  await assertZeroOverflow()
  await presetsDialog.getByRole('button', { name: 'Close' }).click()
  await expect(presetsDialog).not.toBeVisible()

  // Tone3000Browser opens fullscreen above the docked inspector & tab bar with legible mobile cards
  await page.route('**/api/v1/**', async (route) => {
    const url = route.request().url()
    if (url.includes('/tones/search')) {
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          data: [
            {
              id: 101,
              title: 'Gibson GA-9 (1957), orig Jensen, Vol2',
              description:
                'Vintage tweed combo capture https://example.com/very-long-unbroken-reference-url-for-mobile-wrapping-check',
              gear: 'amp',
              format: 'nam',
              license: 'CC0',
              images: [
                'data:image/svg+xml,<svg xmlns="http://www.w3.org/2000/svg" width="320" height="180"><rect width="320" height="180" fill="%238a5a32"/></svg>',
              ],
              sizes: ['standard'],
              makes: ['Gibson'],
              tags: ['vintage'],
              downloads_count: 782,
              favorites_count: 42,
              models_count: 2,
              user: {
                id: '1',
                username: 'JOEBOR1776',
                avatar_url: null,
                url: 'https://www.tone3000.com/JOEBOR1776',
              },
              created_at: '2026-01-01T00:00:00Z',
              url: 'https://www.tone3000.com/tones/101',
            },
          ],
          total: 1,
          page: 1,
          page_size: 25,
        }),
      })
    }
    if (url.includes('/models')) {
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          data: [
            {
              id: 501,
              name: 'GA9_Vol2_Bright_Jensen_Capture_UnbrokenLongVariantName',
              size: 'standard',
              architecture_version: '2',
              model_url: 'https://www.tone3000.com/api/v1/models/501/download',
              created_at: '2026-01-01T00:00:00Z',
              updated_at: '2026-01-01T00:00:00Z',
              user_id: '1',
              tone_id: 101,
            },
            {
              id: 502,
              name: 'GA9_Vol4_Driven',
              size: 'nano',
              architecture_version: '2',
              model_url: 'https://www.tone3000.com/api/v1/models/502/download',
              created_at: '2026-01-01T00:00:00Z',
              updated_at: '2026-01-01T00:00:00Z',
              user_id: '1',
              tone_id: 101,
            },
          ],
          total: 2,
          page: 1,
          page_size: 50,
        }),
      })
    }
    return route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ data: [], total: 0, page: 1, page_size: 25 }),
    })
  })
  await page.evaluate(() => {
    sessionStorage.setItem(
      't3k_tokens',
      JSON.stringify({
        access_token: 'e2e-token',
        refresh_token: 'e2e-refresh',
        expires_at: Date.now() + 3600_000,
      }),
    )
  })
  await page.getByRole('button', { name: 'Add a block at row 2, column 5' }).click()
  const addDialog = page.getByRole('dialog', { name: 'Add a block' })
  await expect(addDialog).toBeVisible()
  await addDialog.getByRole('menuitem', { name: 'Amp', exact: true }).click()
  const t3kDialog = page.getByRole('dialog', { name: /TONE3000 CATALOG/ })
  await expect(t3kDialog).toBeVisible()
  await expect(t3kDialog.getByRole('button', { name: 'Filters' })).toBeVisible()
  await expect(t3kDialog.getByRole('button', { name: 'ALL', exact: true })).toBeVisible()
  await expect(t3kDialog.getByRole('button', { name: 'FAVORITES' })).toBeVisible()
  await expect(t3kDialog.getByRole('button', { name: /MY MODELS/ })).toBeVisible()
  const t3kZ = await t3kDialog.evaluate((el) => Number(getComputedStyle(el).zIndex))
  const tabBarZ = await page
    .getByTestId('mobile-tab-bar')
    .evaluate((el) => Number(getComputedStyle(el).zIndex))
  expect(t3kZ).toBeGreaterThan(tabBarZ)

  const cardItem = t3kDialog.locator('ul > li').first()
  await expect(cardItem.getByText('Gibson GA-9 (1957), orig Jensen, Vol2')).toBeVisible()
  await expect(cardItem.getByText(/Captured by JOEBOR1776/i)).toBeVisible()
  await expect(cardItem.getByRole('button', { name: /Download/i })).toBeVisible()
  const cardBox = await cardItem.boundingBox()
  expect(cardBox).not.toBeNull()
  expect(cardBox!.height).toBeGreaterThanOrEqual(240)
  const cardImgBox = await cardItem.locator('img').boundingBox()
  expect(cardImgBox).not.toBeNull()
  expect(cardImgBox!.height).toBeGreaterThanOrEqual(150)

  // Opening Model Details from a catalog card renders a cleanly stacked mobile sheet
  await cardItem
    .getByRole('button', { name: /View details for/i })
    .first()
    .click()
  const detailsDialog = page.getByRole('dialog', { name: 'Model Details' })
  await expect(detailsDialog).toBeVisible()
  const detailsZ = await detailsDialog.evaluate((el) => Number(getComputedStyle(el).zIndex))
  expect(detailsZ).toBeGreaterThan(t3kZ)

  await expect(
    detailsDialog.getByText('GA9_Vol2_Bright_Jensen_Capture_UnbrokenLongVariantName'),
  ).toBeVisible()
  await expect(detailsDialog.getByText('standard · A2')).toBeVisible()
  await expect(detailsDialog.getByText(/Vintage tweed combo capture/)).toBeVisible()
  // One evaluate, not two boundingBox() calls: the sheet may still be sliding in,
  // and separate reads would compare positions from different frames.
  const listBelowHero = await detailsDialog.evaluate(
    (el) =>
      el.querySelector('ul')!.getBoundingClientRect().top -
      el.querySelector('img')!.getBoundingClientRect().bottom,
  )
  expect(listBelowHero).toBeGreaterThan(-1)
  await assertZeroOverflow()

  await detailsDialog.getByRole('button', { name: 'Close' }).click()
  await expect(detailsDialog).not.toBeVisible()
  await expect(t3kDialog).toBeVisible()

  await assertZeroOverflow()
  await t3kDialog.getByRole('button', { name: 'Close' }).click()
  await expect(t3kDialog).not.toBeVisible()
})

test('Phase 5 TABS view factory exercise and TabWorkspace fit cleanly on small phone (375x812)', async ({
  page,
}) => {
  await page.setViewportSize({ width: 375, height: 812 })

  const assertZeroOverflow = async () => {
    const dims = await page.evaluate(() => ({
      scrollWidth: document.documentElement.scrollWidth,
      innerWidth: window.innerWidth,
    }))
    expect(dims.scrollWidth).toBeLessThanOrEqual(375)
    expect(dims.innerWidth).toBeLessThanOrEqual(375)
  }

  await powerOn(page)

  const tabBar = page.getByTestId('mobile-tab-bar')
  await tabBar.getByRole('button', { name: 'TABS' }).click()
  await assertZeroOverflow()

  // TABS opens the seeded factory exercise directly instead of an empty screen
  await expect(page.getByText('Practice with interactive tabs')).not.toBeVisible()

  // TabWorkspace toolbars and Play/Edit mode switch render cleanly without overflow
  const wsToolbar = page.getByRole('toolbar', { name: 'Tab workspace controls' })
  const transportToolbar = page.getByRole('toolbar', { name: 'Transport and practice controls' })
  await expect(wsToolbar).toBeVisible({ timeout: 20000 })
  await expect(transportToolbar).toBeVisible()
  await expect(wsToolbar.getByRole('button', { name: 'Play', exact: true })).toHaveAttribute(
    'aria-pressed',
    'true',
  )
  await expect(wsToolbar.getByRole('button', { name: 'Edit', exact: true })).toBeVisible()
  await assertZeroOverflow()

  // Practice popover opens as a bottom sheet on mobile
  await wsToolbar.getByRole('button', { name: 'Practice controls' }).click()
  const closePractice = page.getByRole('button', { name: 'Close Practice controls' })
  await expect(closePractice).toBeVisible()
  await assertZeroOverflow()
  await closePractice.click()
  await expect(closePractice).not.toBeVisible()

  // File popover opens as a bottom sheet and opens Keyboard shortcuts sheet
  await wsToolbar.getByRole('button', { name: 'File' }).click()
  const shortcutsBtn = page.getByRole('button', { name: 'Keyboard shortcuts (?)' })
  await expect(shortcutsBtn).toBeVisible()
  await shortcutsBtn.click()
  const shortcutsDialog = page.getByRole('dialog', { name: 'Keyboard shortcuts' })
  await expect(shortcutsDialog).toBeVisible()
  await assertZeroOverflow()
  await shortcutsDialog.getByRole('button', { name: 'Close' }).click()
  await expect(shortcutsDialog).not.toBeVisible()
})

test('Phase 6 VISUALS view uses full-bleed mobile stage, docked visuals sheet, and docked controls sheet (375x812)', async ({
  page,
}) => {
  test.slow()
  await page.setViewportSize({ width: 375, height: 812 })

  const assertZeroOverflow = async () => {
    const dims = await page.evaluate(() => ({
      scrollWidth: document.documentElement.scrollWidth,
      innerWidth: window.innerWidth,
    }))
    expect(dims.scrollWidth).toBeLessThanOrEqual(375)
    expect(dims.innerWidth).toBeLessThanOrEqual(375)
  }

  await powerOn(page)

  const tabBar = page.getByTestId('mobile-tab-bar')
  await tabBar.getByRole('button', { name: 'VISUALS' }).click()
  await assertZeroOverflow()

  // Canvas fills the mobile stage full-bleed
  const canvasBox = await page.locator('canvas').boundingBox()
  expect(canvasBox).not.toBeNull()
  expect(canvasBox!.width).toBeGreaterThanOrEqual(370)
  expect(canvasBox!.height).toBeGreaterThanOrEqual(500)

  // Visuals trigger opens the docked visuals BottomSheet and switches scenes
  await page.locator('main').getByRole('button', { name: 'Visuals', exact: true }).click()
  const visualsSheet = page.getByRole('dialog', { name: 'Visuals' })
  await expect(visualsSheet).toBeVisible()
  await assertZeroOverflow()
  const sceneNav = visualsSheet.getByRole('navigation', { name: 'Visuals' })
  const secondSceneBtn = sceneNav.locator('button').nth(1)
  await secondSceneBtn.click()
  await expect(secondSceneBtn).toHaveAttribute('aria-current', 'page')

  // Controls trigger swaps cleanly to the docked controls BottomSheet without overflowing
  await page.getByRole('button', { name: 'Controls' }).click()
  await expect(visualsSheet).not.toBeVisible()
  const controlsSheet = page.getByRole('dialog', { name: /controls$/ })
  await expect(controlsSheet).toBeVisible()
  await expect(controlsSheet.getByRole('button', { name: 'Reset scene params' })).toBeVisible()
  await assertZeroOverflow()

  await controlsSheet.getByRole('button', { name: 'Close' }).click()
  await expect(controlsSheet).not.toBeVisible()
})

test('mobile BottomSheet and Dialog sheet animate in and out cleanly (375x812)', async ({
  page,
}) => {
  await page.setViewportSize({ width: 375, height: 812 })
  await powerOn(page)

  // 1. BottomSheet (Tools & settings): verify entry + exit transitions and clean unmount
  await page.getByRole('button', { name: 'Tools & settings' }).click()
  const toolsDialog = page.getByRole('dialog', { name: 'Tools & settings' })
  await expect(toolsDialog).toBeVisible()

  const toolsEntry = await toolsDialog.evaluate((el) => {
    const style = getComputedStyle(el)
    return {
      hasTransition: style.transitionDuration !== '0s',
      activeAnimations: el.getAnimations().length + (el.parentElement?.getAnimations().length ?? 0),
    }
  })
  expect(toolsEntry.hasTransition).toBe(true)

  // Wait for entry transition to settle before triggering close
  await toolsDialog.evaluate(async (el) => {
    const anims = [...el.getAnimations(), ...(el.parentElement?.getAnimations() ?? [])]
    await Promise.allSettled(anims.map((a) => a.finished))
  })

  await toolsDialog.getByRole('button', { name: 'Close' }).click()
  const toolsExit = await page.evaluate(() => {
    const host = document.querySelector('[data-closing="true"]')
    const sheet = host?.querySelector('[role="dialog"]')
    return {
      hasClosingAttr: host !== null,
      activeAnimations: (host?.getAnimations().length ?? 0) + (sheet?.getAnimations().length ?? 0),
    }
  })
  expect(toolsExit.hasClosingAttr).toBe(true)
  expect(toolsExit.activeAnimations).toBeGreaterThan(0)
  await expect(page.getByRole('dialog', { name: 'Tools & settings' })).toHaveCount(0)

  // 2. Dialog mobilePresentation="sheet" (Tuner): verify entry + exit transitions and clean unmount
  await page.locator('[data-tour="tuner-trigger"]').click()
  const tunerDialog = page.getByRole('dialog', { name: 'Tuner' })
  await expect(tunerDialog).toBeVisible()

  await tunerDialog.evaluate(async (el) => {
    const panel = el.firstElementChild
    const anims = [...el.getAnimations(), ...(panel?.getAnimations() ?? [])]
    await Promise.allSettled(anims.map((a) => a.finished))
  })

  await tunerDialog.getByRole('button', { name: 'Close' }).click()
  const tunerExit = await page.evaluate(() => {
    const overlay = document.querySelector('[data-closing="true"]')
    const panel = overlay?.firstElementChild
    return {
      hasClosingAttr: overlay !== null,
      activeAnimations:
        (overlay?.getAnimations().length ?? 0) + (panel?.getAnimations().length ?? 0),
    }
  })
  expect(tunerExit.hasClosingAttr).toBe(true)
  expect(tunerExit.activeAnimations).toBeGreaterThan(0)
  await expect(page.getByRole('dialog', { name: 'Tuner' })).toHaveCount(0)
})
