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

async function resetBrowserState(page: Page, opts?: { dismissOnboarding?: boolean }) {
  // Each test runs in a fresh BrowserContext (empty IndexedDB + localStorage).
  // Seed dismissal flags before first app boot instead of goto -> deleteDatabase
  // -> reload, which wastes ~2-4s and can race IndexedDB's onblocked handler
  // (see stability-regression.spec.ts). Guard with sessionStorage so a later
  // page.reload() inside the same test keeps persisted localStorage state.
  await page.addInitScript((dismissOnboarding) => {
    if (sessionStorage.getItem('__openaxe_e2e_init')) return
    sessionStorage.setItem('__openaxe_e2e_init', '1')
    localStorage.clear()
    localStorage.setItem('openaxe:factory-setup-dismissed', '1')
    if (dismissOnboarding) {
      localStorage.setItem('openaxe:onboarding-dismissed', '1')
    }
  }, opts?.dismissOnboarding ?? false)
  await page.goto('/')
}

test('auto-launches Driver.js welcome tour on first run and persists completion', async ({
  page,
  isMobile,
}) => {
  test.skip(isMobile, 'Desktop first-run walkthrough step count')
  await resetBrowserState(page, { dismissOnboarding: false })
  await powerOn(page)

  const popover = page.locator('.driver-popover.openaxe-driver-popover')
  await expect(popover).toBeVisible({ timeout: 5000 })
  await expect(popover.locator('.driver-popover-title')).toContainText('Welcome to OpenAxe')
  await expect(popover.locator('.driver-popover-next-btn')).toHaveAttribute(
    'data-variant',
    'accent',
  )
  await expect(popover.locator('.driver-popover-close-btn button')).toHaveAttribute(
    'data-variant',
    'default',
  )

  // Step through to the end and click Done, waiting for each step transition.
  for (let i = 0; i < 12; i++) {
    const progressText = (
      await popover.locator('.driver-popover-progress-text').textContent()
    )?.trim()
    const nextBtn = popover.locator('.driver-popover-next-btn')
    const text = (await nextBtn.textContent())?.trim()
    await nextBtn.click()
    if (text === 'Done') break
    if (progressText) {
      await expect(popover.locator('.driver-popover-progress-text')).not.toHaveText(progressText)
    }
  }

  await expect(popover).not.toBeVisible()

  // Reloading (accepting the tab-close confirmation prompt) should NOT
  // auto-launch the tour again.
  page.once('dialog', (dialog) => {
    void dialog.accept()
  })
  await page.reload()
  await powerOn(page)
  await page.waitForTimeout(450)
  await expect(popover).not.toBeVisible()
})

test('opens Help menu, runs contextual RIG/TABS/VISUALS tours, shortcuts, and reset', async ({
  page,
  isMobile,
}) => {
  test.skip(isMobile, 'Desktop header Help menu')
  // Sequentially mounts RIG, TABS (alphaTab), and VISUALS (three_webgpu) on
  // one page; under headless Firefox/WebKit CI load this can exceed 30s even
  // with WebGL/WebGPU stubbed out.
  test.setTimeout(90_000)
  // Avoid software WebGL2 shader compilation starving headless CI workers while
  // still exercising VisualsView's stage, scene list, controls, and tour.
  await page.addInitScript(() => {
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
  await resetBrowserState(page, { dismissOnboarding: true })
  await powerOn(page)

  const helpBtn = page.getByRole('button', { name: 'Help & interactive tours' })
  await helpBtn.click()
  await page.getByRole('menuitem', { name: /Tour RIG View/i }).click()

  const popover = page.locator('.driver-popover.openaxe-driver-popover')
  await expect(popover).toBeVisible()
  await expect(popover.locator('.driver-popover-title')).toContainText('Scenes')
  await popover.getByRole('button', { name: 'Close' }).click()
  await expect(popover).not.toBeVisible()

  // Switch to TABS view -> Help menu defaults to TABS tour
  await page.getByRole('button', { name: 'TABS' }).click()
  await helpBtn.click()
  await page.getByRole('menuitem', { name: /Tour TABS View/i }).click()
  await expect(popover).toBeVisible()
  await expect(popover.locator('.driver-popover-title')).toContainText('Tab Library')
  await popover.getByRole('button', { name: 'Close' }).click()
  await expect(popover).not.toBeVisible()

  // Switch to VISUALS view -> Help menu defaults to VISUALS tour
  await page.getByRole('button', { name: 'VISUALS' }).click()
  await helpBtn.click()
  await page.getByRole('menuitem', { name: /Tour VISUALS View/i }).click()
  await expect(popover).toBeVisible()
  await expect(popover.locator('.driver-popover-title')).toContainText('3D Audio-Reactive Stage')
  await popover.getByRole('button', { name: 'Close' }).click()
  await expect(popover).not.toBeVisible()

  // Switch to CAPTURE view -> Help menu defaults to CAPTURE tour
  await page.getByRole('button', { name: 'CAPTURE' }).click()
  await helpBtn.click()
  await page.getByRole('menuitem', { name: /Tour CAPTURE View/i }).click()
  await expect(popover).toBeVisible()
  await expect(popover.locator('.driver-popover-title')).toContainText(
    '4-Step .nam Capture Pipeline',
  )
  await popover.getByRole('button', { name: 'Close' }).click()
  await expect(popover).not.toBeVisible()

  // Keyboard shortcuts modal + reset progress
  await helpBtn.click()
  await page.getByRole('menuitem', { name: /Keyboard Shortcuts/i }).click()
  const shortcuts = page.getByRole('dialog', { name: 'KEYBOARD SHORTCUTS' })
  await expect(shortcuts).toBeVisible()
  await shortcuts.getByRole('button', { name: 'Done', exact: true }).click()
  await expect(shortcuts).not.toBeVisible()

  await helpBtn.click()
  await page.getByRole('menuitem', { name: /Reset tour progress/i }).click()
  const stored = await page.evaluate(() => localStorage.getItem('openaxe:onboarding-progress'))
  expect(stored).toBeNull()
})

test('launches in-dialog Settings tour and closes only the tour on Escape', async ({
  page,
  isMobile,
}) => {
  test.skip(isMobile, 'Desktop dialog tour check')
  await resetBrowserState(page, { dismissOnboarding: true })
  await powerOn(page)

  await page.getByRole('button', { name: 'Settings' }).click()
  const settingsDialog = page.getByRole('dialog', { name: 'Settings' })
  await expect(settingsDialog).toBeVisible()

  await settingsDialog.getByRole('button', { name: 'Tour this dialog' }).click()
  const popover = page.locator('.driver-popover.openaxe-driver-popover')
  await expect(popover).toBeVisible()
  await expect(popover.locator('.driver-popover-title')).toContainText('Settings Tabs')

  // Escape closes ONLY the Driver.js tour; Settings remains open.
  await page.keyboard.press('Escape')
  await expect(popover).not.toBeVisible()
  await expect(settingsDialog).toBeVisible()
})

test('walks the whole Settings tour, opening the tab each step points at', async ({
  page,
  isMobile,
}) => {
  test.skip(isMobile, 'Desktop dialog tour check')
  await resetBrowserState(page, { dismissOnboarding: true })
  await powerOn(page)

  await page.getByRole('button', { name: 'Settings' }).click()
  const settingsDialog = page.getByRole('dialog', { name: 'Settings' })
  // Start away from Audio, so the first steps have to switch tabs.
  await settingsDialog.getByRole('tab', { name: 'Storage' }).click()
  await settingsDialog.getByRole('button', { name: 'Tour this dialog' }).click()

  const popover = page.locator('.driver-popover.openaxe-driver-popover')
  const steps: Array<{ title: string; tab: string; target: string }> = [
    { title: 'Settings Tabs', tab: 'Audio', target: 'settings-tabs' },
    { title: 'Performance & Latency Readout', tab: 'Audio', target: 'header-perf' },
    { title: 'Audio I/O', tab: 'Audio', target: 'settings-audio' },
    { title: 'NAM Model Quality', tab: 'Sound', target: 'settings-quality' },
    { title: 'MIDI Hardware & Inputs', tab: 'MIDI', target: 'settings-midi' },
    { title: 'Camera Setup', tab: 'Camera', target: 'settings-camera' },
    { title: 'General Options', tab: 'General', target: 'settings-general' },
    { title: 'Tone3000 Account & Factory Pack', tab: 'Tone3000', target: 'settings-tone3000' },
    { title: 'Backup, Restore & Cache', tab: 'Storage', target: 'settings-backup' },
  ]
  for (const [i, step] of steps.entries()) {
    await expect(popover.locator('.driver-popover-title')).toContainText(step.title)
    await expect(settingsDialog.getByRole('tab', { name: step.tab })).toHaveAttribute(
      'aria-selected',
      'true',
    )
    // The highlighted section is on screen, not on a hidden tab.
    await expect(page.locator(`[data-tour="${step.target}"]`)).toBeVisible()
    const next = popover.locator('.driver-popover-next-btn')
    await expect(next).toHaveText(i === steps.length - 1 ? 'Done' : 'Next')
    await next.click()
  }

  await expect(popover).not.toBeVisible()
  // The user opened Settings themselves, so the tour leaves it open.
  await expect(settingsDialog).toBeVisible()
})

test('supports mobile Help & Tours via MobileToolsSheet', async ({ page }, testInfo) => {
  test.skip(
    testInfo.project.name !== 'chromium-mobile',
    'Mobile Help sheet runs under chromium-mobile',
  )
  await resetBrowserState(page, { dismissOnboarding: true })
  await powerOn(page)

  await page.getByRole('button', { name: 'Tools & settings' }).click()
  await page.getByRole('button', { name: 'Help & Tours' }).click()

  const helpSheet = page.getByRole('dialog', { name: 'Help & Tours' })
  await expect(helpSheet).toBeVisible()
  await helpSheet.getByRole('button', { name: /Tour RIG View/i }).click()

  const popover = page.locator('.driver-popover.openaxe-driver-popover')
  await expect(popover).toBeVisible()
  await popover.getByRole('button', { name: 'Close' }).click()
  await expect(popover).not.toBeVisible()
})

test('walks the Global Mixer tour from the Help menu and closes the mixer', async ({
  page,
  isMobile,
}) => {
  test.skip(isMobile, 'Desktop header Help menu')
  await resetBrowserState(page, { dismissOnboarding: true })
  await powerOn(page)

  await page.getByRole('button', { name: 'Help & interactive tours' }).click()
  await page.getByRole('menuitem', { name: /Global Mixer/i }).click()

  const mixer = page.getByRole('dialog', { name: 'GLOBAL MIXER' })
  const popover = page.locator('.driver-popover.openaxe-driver-popover')
  const steps = [
    { title: 'One Strip per Source', target: 'mixer-strips' },
    { title: 'Pan, Mute, Solo & Level', target: 'mixer-rig' },
    { title: 'Metronome & Separate Outputs', target: 'mixer-metronome' },
    { title: 'PLAYER, YouTube & Spotify', target: 'mixer-player' },
    { title: 'Master Level, Mute & Limiter', target: 'mixer-master' },
  ]
  for (const [i, step] of steps.entries()) {
    await expect(popover.locator('.driver-popover-title')).toContainText(step.title)
    await expect(mixer.locator(`[data-tour="${step.target}"]`)).toHaveClass(/driver-active-element/)
    const next = popover.locator('.driver-popover-next-btn')
    await expect(next).toHaveText(i === steps.length - 1 ? 'Done' : 'Next')
    await next.click()
  }

  await expect(popover).not.toBeVisible()
  // The tour opened the mixer, so it closes it again.
  await expect(mixer).not.toBeVisible()
})

test('the scenes tour, started from the preset list, shows the channel letters', async ({
  page,
}) => {
  await page.addInitScript(() => {
    localStorage.setItem('openaxe:factory-setup-dismissed', '1')
    localStorage.setItem('openaxe:onboarding-dismissed', '1')
  })
  await page.goto('/')
  await page
    .getByRole('dialog', { name: 'Power on' })
    .getByRole('button', { name: 'Power on' })
    .click()
  await expect(page.getByRole('button', { name: 'Power off' })).toBeVisible({ timeout: 30000 })
  await page.evaluate(async () => {
    const { useGraphStore } = await import('/src/state/graphStore.ts')
    useGraphStore.getState().addBlock('amp', 3, 3)
  })
  await page.getByRole('button', { name: /^Amp block/ }).click()

  await page.getByRole('button', { name: 'PRESETS', exact: true }).click()
  const list = page.getByRole('dialog', { name: 'PRESETS', exact: true })
  await list.getByRole('button', { name: 'Tour this dialog' }).click()
  const step = page.locator('.driver-popover')
  await expect(step).toContainText('8 Scenes per Preset')
  // It would cover the rig.
  await expect(list).toBeHidden()
  await step.getByRole('button', { name: /next/i }).click()
  await expect(step).toContainText('Channels A to D')
  await expect(page.locator('[data-tour="channel-selector"]')).toHaveClass(/driver-active-element/)
  await step.getByRole('button', { name: /next/i }).click()
  await expect(step).toContainText('Save & Browse Presets')
  await step.getByRole('button', { name: /next/i }).click()
  await expect(list).toBeVisible()
})
