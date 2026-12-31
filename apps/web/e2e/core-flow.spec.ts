import { test, expect, type Page } from '@playwright/test'

/** wasm engine init + AudioWorklet registration - generous under parallel cross-browser load. */
const POWER_ON_TIMEOUT = 30000

/**
 * Powers on via the PowerGate overlay and waits for the engine to reach
 * 'ready'. Checks the "Power off" button rather than the status text: only
 * Chromium's fake-media-device flag (see playwright.config.ts) grants the
 * mic, so on Firefox/WebKit the status text is legitimately "Running ·
 * no mic" instead of "Running" - the power button's label flip is the one
 * signal that's the same in every browser. Everything in the grid sits
 * behind the PowerGate until this resolves - see PowerGate.tsx.
 */
async function powerOn(page: Page) {
  await page
    .getByRole('dialog', { name: 'Power on' })
    .getByRole('button', { name: 'Power on' })
    .click()
  await expect(page.getByRole('button', { name: 'Power off' })).toBeVisible({
    timeout: POWER_ON_TIMEOUT,
  })
}

/**
 * The core flow issue #11 asks for: load app → power on → place a block →
 * save a preset → reload it. Runs against a real browser (see
 * playwright.config.ts), so it exercises the actual Web Audio engine that
 * Vitest's jsdom environment can never reach - this is deliberately the
 * only layer that does.
 */
test.beforeEach(async ({ page }) => {
  // Each test runs in a fresh BrowserContext (empty IndexedDB + localStorage).
  // Seed dismissal flags before first app boot instead of goto -> deleteDatabase
  // -> reload, which wastes ~2-4s and can race IndexedDB's onblocked handler
  // (see stability-regression.spec.ts). Guard with sessionStorage so a later
  // page.reload() inside the preset-reload test keeps persisted localStorage.
  await page.addInitScript(() => {
    if (sessionStorage.getItem('__openaxe_e2e_init')) return
    sessionStorage.setItem('__openaxe_e2e_init', '1')
    localStorage.clear()
    // Treat this as an established session so the first-run factory dialog
    // and onboarding walkthrough never appear.
    localStorage.setItem('openaxe:factory-setup-dismissed', '1')
    localStorage.setItem('openaxe:onboarding-dismissed', '1')
  })
  await page.goto('/')
})

test('gates the app behind a power-on overlay until started', async ({ page }) => {
  const gate = page.getByRole('dialog', { name: 'Power on' })
  await expect(gate).toBeVisible()
  await expect(gate.getByRole('button', { name: 'Power on' })).toBeVisible()
  // The grid stays mounted underneath (just visually covered), ready the instant the gate clears.
  await expect(page.getByText('INPUT', { exact: true })).toBeVisible()
  await expect(page.getByText('OUTPUT', { exact: true })).toBeVisible()

  await powerOn(page)
  await expect(gate).not.toBeVisible()
})

test('places a block, auto-opens the Tone3000 catalog, and powers on', async ({ page }) => {
  await powerOn(page)

  // A fresh session loads the first starter preset, whose five blocks fill
  // columns 1-5 (see factoryRigs.ts) - column 6 is the first empty cell.
  await page.getByRole('button', { name: 'Add a block at row 1, column 6' }).click()
  await page.getByRole('menuitem', { name: 'Amp', exact: true }).click()

  // A freshly placed core block never has a model loaded yet - the catalog
  // should open on its own (see openCatalogForNewBlock.ts).
  const catalog = page.getByRole('dialog', { name: 'Tone3000 catalog' })
  await expect(catalog).toBeVisible()
  await catalog.getByRole('button', { name: 'Close' }).click()
  await expect(catalog).not.toBeVisible()

  await expect(
    page.getByRole('button', { name: 'Amp block - click or Enter to edit, arrow keys to move' }),
  ).toBeVisible()
})

test('saves the current grid as a preset and reloads it', async ({ page }) => {
  const presetName = `e2e-preset-${Date.now()}`

  await powerOn(page)

  // Column 6 is the first empty cell, as above. A Phaser, because the starter
  // preset has none and its accessible name must be the only one.
  await page.getByRole('button', { name: 'Add a block at row 1, column 6' }).click()
  await page.getByRole('menuitem', { name: 'Phaser' }).click()
  await page.getByRole('dialog', { name: 'Tone3000 catalog' }).waitFor({ state: 'hidden' })

  await page.getByRole('button', { name: 'PRESETS' }).click()
  const presetDialog = page.getByRole('dialog', { name: 'PRESETS' })
  await expect(presetDialog).toBeVisible()
  await presetDialog.getByRole('button', { name: 'Save Current', exact: true }).click()
  const naming = page.getByRole('dialog', { name: 'Save preset' })
  await naming.getByRole('textbox', { name: 'Preset name' }).fill(presetName)
  await naming.getByRole('button', { name: 'SAVE' }).click()
  await expect(presetDialog.getByText(presetName)).toBeVisible()
  await presetDialog.getByRole('button', { name: 'Close' }).click()

  // Reload to a clean grid (accepting the tab-close confirmation prompt),
  // then bring the saved preset back.
  page.once('dialog', (dialog) => {
    void dialog.accept()
  })
  await page.reload()
  await powerOn(page)

  await page.getByRole('button', { name: 'PRESETS' }).click()
  const reopenedDialog = page.getByRole('dialog', { name: 'PRESETS' })
  await expect(reopenedDialog.getByText(presetName)).toBeVisible()
  await reopenedDialog.getByRole('button', { name: `Load ${presetName}` }).click()

  // Phaser is backed by packages/core compiled to WASM - restoring it from a preset re-fetches and
  // re-instantiates that WASM module, same "generous under parallel
  // cross-browser CI load" category as POWER_ON_TIMEOUT above, so it needs
  // the same headroom rather than Playwright's 5s default.
  await expect(
    page.getByRole('button', {
      name: 'Phaser block - click or Enter to edit, arrow keys to move',
    }),
  ).toBeVisible({ timeout: POWER_ON_TIMEOUT })
})

// No fixture .nam/IR files ship in this repo (third-party assets aren't ours
// to redistribute - see .gitignore), and Tone3000 browsing needs a real
// OAuth connection this suite can't automate, so "hear sound" in the
// original ask is covered as far as "reaches a running, block-populated
// engine" rather than actual audio-output assertions.

/** Theory's mode controls: a drawer on narrow screens (issue #522), open it first. */
async function theoryControls(page: Page) {
  const show = page.getByRole('button', { name: 'Show theory controls' })
  if (await show.isVisible()) await show.click()
  return page.locator('#theory-controls')
}

async function closeTheoryControls(page: Page) {
  const close = page.getByRole('button', { name: 'Close Theory controls' })
  if (await close.isVisible()) await close.click()
}

test('THEORY & TABS: generates a scale in Theory and opens it in Tabs (issue #519)', async ({
  page,
}) => {
  await powerOn(page)
  const nav = page.getByRole('navigation', { name: 'Views' })
  await nav.getByRole('button', { name: 'THEORY' }).click()

  await expect(page.getByText('A Minor pentatonic', { exact: true })).toBeVisible()

  await page.getByRole('radio', { name: 'Chords' }).click()
  await expect(page.getByRole('list', { name: 'Am7 voicings' })).toBeVisible()
  await page.getByRole('radio', { name: 'Scales' }).click()

  await (await theoryControls(page)).getByRole('button', { name: 'Study in tabs' }).click()
  await expect(nav.getByRole('button', { name: 'TABS' })).toHaveAttribute('aria-current', 'page')
  await expect(page.getByRole('toolbar', { name: 'Tab workspace controls' })).toBeVisible({
    timeout: 20000,
  })

  // Back in Theory, the generated exercise can be tracked as learning.
  await nav.getByRole('button', { name: 'THEORY' }).click()
  await expect(
    (await theoryControls(page)).getByRole('combobox', { name: 'Learning status' }),
  ).toBeVisible()
  await closeTheoryControls(page)

  // Study a chord too, so Tabs remembers the chord as its last item; then a
  // click on the scale in the library must open the scale, not resume the chord.
  const workspace = page.getByRole('toolbar', { name: 'Tab workspace controls' })
  await page.getByRole('radio', { name: 'Chords' }).click()
  await (await theoryControls(page)).getByRole('button', { name: 'Study in tabs' }).click()
  await expect(workspace.getByText(/^Am7 chord/)).toBeVisible({ timeout: 20000 })
  await nav.getByRole('button', { name: 'THEORY' }).click()
  await closeTheoryControls(page)
  // (On a phone Theory's library starts hidden.)
  const showLibrary = page.getByRole('button', { name: 'Show library' })
  if (await showLibrary.isVisible()) await showLibrary.click()
  await page
    .getByRole('button', { name: /^A minor pentatonic/ })
    .first()
    .click()
  // (On a phone the library, and the sub-view tabs with it, closes on open.)
  await expect(workspace.getByText(/^A minor pentatonic/)).toBeVisible({ timeout: 20000 })
  await expect(workspace.getByText(/^Am7 chord/)).toHaveCount(0)
})

test('dragging a block onto another with the mouse swaps the two', async ({ page, isMobile }) => {
  test.skip(isMobile, 'by touch a block is held first, see mobile-layout.spec.ts')
  await powerOn(page)
  const card = (kind: string) => page.locator(`[data-tour="block-card"][title="${kind}"]`)
  const chain = () =>
    page
      .locator('[data-tour="block-card"]')
      .evaluateAll((all) =>
        all
          .sort((a, b) => a.getBoundingClientRect().left - b.getBoundingClientRect().left)
          .map((el) => el.getAttribute('title')),
      )
  await expect.poll(chain).toEqual(['Comp', 'EQ', 'Chorus', 'Delay', 'Reverb'])

  const from = (await card('Comp').boundingBox())!
  const to = (await card('Delay').boundingBox())!
  const start = { x: from.x + from.width / 2, y: from.y + from.height / 2 }
  await page.mouse.move(start.x, start.y)
  // Sent together: on a busy machine a wait in between is a press and hold, which opens a menu.
  await Promise.all([page.mouse.down(), page.mouse.move(start.x + 20, start.y)])
  await page.mouse.move(to.x + to.width / 2 + 25, to.y + to.height / 2 + 20, { steps: 8 })
  // Comp snaps to Delay's cell, and Delay shows faded in the one Comp left.
  const left = async (kind: string) => Math.round((await card(kind).boundingBox())!.x)
  await expect.poll(() => left('Delay')).toBe(Math.round(from.x))
  await expect(card('Delay')).toHaveCSS('opacity', '0.45')
  const middle = async (kind: string) => {
    const box = (await card(kind).boundingBox())!
    return box.x + box.width / 2
  }
  await expect
    .poll(async () => Math.abs((await middle('Comp')) - (to.x + to.width / 2)))
    .toBeLessThan(4)
  await page.mouse.up()
  await expect.poll(chain).toEqual(['Delay', 'EQ', 'Chorus', 'Comp', 'Reverb'])
  await expect(card('Delay')).toHaveCSS('opacity', '1')
  await expect(page.locator('[data-gliding]')).toHaveCount(0)
})

test('a chip dragged from the shelf snaps to a free cell, and to no other', async ({
  page,
  isMobile,
}) => {
  test.skip(isMobile, 'phones have no shelf')
  await powerOn(page)
  const chip = page.getByRole('button', { name: 'Drag Phaser onto the grid' })
  const ghost = page.locator('[data-palette-ghost]')
  const middle = async (of: ReturnType<Page['locator']>) => {
    const box = (await of.boundingBox())!
    return { x: box.x + box.width / 2, y: box.y + box.height / 2 }
  }
  /** How far the ghost is from a point. */
  const away = async (to: { x: number; y: number }) => {
    const at = await middle(ghost)
    return Math.hypot(at.x - to.x, at.y - to.y)
  }
  await chip.scrollIntoViewIfNeeded()
  const free = await middle(page.getByRole('button', { name: 'Add a block at row 2, column 7' }))
  const taken = await middle(page.locator('[data-tour="block-card"][title="Delay"]'))
  const from = await middle(chip)

  await page.mouse.move(from.x, from.y)
  await page.mouse.down()
  await page.mouse.move(taken.x + 20, taken.y + 20, { steps: 5 })
  await expect.poll(() => away({ x: taken.x + 20, y: taken.y + 20 })).toBeLessThan(1)
  await page.mouse.move(free.x + 20, free.y + 20, { steps: 5 })
  await expect.poll(() => away(free)).toBeLessThan(1)
  await page.mouse.up()
  await expect(ghost).toHaveCount(0)
  const placed = page.locator('[data-tour="block-card"][title="Phaser"]')
  await expect.poll(async () => (await middle(placed)).x).toBeCloseTo(free.x, 0)
})

test('blocks glide to their cells by arrow key and undo, and shrink away when removed', async ({
  page,
  isMobile,
}) => {
  test.skip(isMobile, 'keyboard and mouse')
  await powerOn(page)
  const card = (kind: string) => page.locator(`[data-tour="block-card"][title="${kind}"]`)
  const left = async (kind: string) => Math.round((await card(kind).boundingBox())!.x)
  /** Whether any block moves between its cells while `act` runs. */
  const glides = async (act: () => Promise<void>) => {
    await page.evaluate(() => {
      const w = window as unknown as { __glided: boolean }
      w.__glided = false
      new MutationObserver(() => {
        if (document.querySelector('[data-gliding]')) w.__glided = true
      }).observe(document.body, { subtree: true, attributes: true, childList: true })
    })
    await act()
    await expect
      .poll(() => page.evaluate(() => (window as unknown as { __glided: boolean }).__glided))
      .toBe(true)
    await expect(page.locator('[data-gliding]')).toHaveCount(0)
  }
  const start = await left('Reverb')
  const step = start - (await left('Delay'))

  // The focus goes along, so the key can be pressed again.
  await card('Reverb').focus()
  await glides(async () => {
    await page.keyboard.press('ArrowRight')
    await page.keyboard.press('ArrowRight')
  })
  expect(await left('Reverb')).toBe(start + 2 * step)
  await expect(card('Reverb')).toBeFocused()

  await glides(() => page.getByRole('button', { name: /^Undo/ }).click())
  await expect.poll(() => left('Reverb')).toBe(start + step)

  await card('EQ').click({ button: 'right' })
  await page.getByRole('menuitem', { name: 'Remove block' }).click()
  await expect(card('EQ')).toHaveCount(0)
  // Nothing is left of the copy that shrank away.
  await expect(page.locator('[data-grid-bounds] [title="EQ"]')).toHaveCount(0)
})

test('the name above the controls is grey while the block is bypassed', async ({
  page,
  isMobile,
}) => {
  test.skip(isMobile, 'phones show the controls in a sheet')
  await powerOn(page)
  const panel = page.locator('[data-tour="block-inspector"]')
  const name = panel.getByText('Comp', { exact: true })
  const colour = () => name.evaluate((el) => getComputedStyle(el).color)
  const orange = await colour()
  await panel.getByRole('button', { name: /^(Bypass Comp|Click to bypass)$/ }).click()
  const grey = await page
    .locator('[data-tour="block-card"][title="Comp"]')
    .getByText('Comp', { exact: true })
    .evaluate((el) => getComputedStyle(el).color)
  await expect.poll(colour).toBe(grey)
  await panel.getByRole('button', { name: /^(Enable Comp|Bypassed - click to enable)$/ }).click()
  await expect.poll(colour).toBe(orange)
})
