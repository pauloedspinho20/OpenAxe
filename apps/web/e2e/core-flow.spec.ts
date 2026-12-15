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

  // Scene slot 1 ("Clean") is the factory default and loads a Compressor +
  // EQ (+ auto Mixer) into columns 1-3 on every fresh session (see
  // factoryScenes.ts) - column 4 is the first actually-empty cell.
  await page.getByRole('button', { name: 'Add a block at row 1, column 4' }).click()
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

  // Scene slot 1 ("Clean") is the factory default and loads a Compressor +
  // EQ (+ auto Mixer) into columns 1-3 on every fresh session (see
  // factoryScenes.ts) - column 4 is the first actually-empty cell. Reverb
  // is used (rather than Compressor) so the new block's accessible name
  // doesn't collide with the factory Compressor already on the grid.
  await page.getByRole('button', { name: 'Add a block at row 1, column 4' }).click()
  await page.getByRole('menuitem', { name: 'Reverb' }).click()
  await page.getByRole('dialog', { name: 'Tone3000 catalog' }).waitFor({ state: 'hidden' })

  await page.getByRole('button', { name: 'PRESETS' }).click()
  const presetDialog = page.getByRole('dialog', { name: 'PRESETS' })
  await expect(presetDialog).toBeVisible()
  await presetDialog.getByPlaceholder('Preset name').fill(presetName)
  await presetDialog.getByRole('button', { name: 'Save Current', exact: true }).click()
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

  // Reverb is now backed by packages/core compiled to WASM (see
  // DragonflyReverb.ts) - restoring it from a preset re-fetches and
  // re-instantiates that WASM module, same "generous under parallel
  // cross-browser CI load" category as POWER_ON_TIMEOUT above, so it needs
  // the same headroom rather than Playwright's 5s default.
  await expect(
    page.getByRole('button', {
      name: 'Reverb block - click or Enter to edit, arrow keys to move',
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

  await expect(page.getByText('A Minor pentatonic')).toBeVisible()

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
