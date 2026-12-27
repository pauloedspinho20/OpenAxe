import { test, expect } from '@playwright/test'

/** wasm engine init + AudioWorklet registration - generous under parallel cross-browser load. */
const POWER_ON_TIMEOUT = 30000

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

/** Per-input phase flip (#644). The null itself is verified by core's CTest suite. */
test('flips a mixer input phase, and undo puts it back', async ({ page }) => {
  await page
    .getByRole('dialog', { name: 'Power on' })
    .getByRole('button', { name: 'Power on' })
    .click()
  await expect(page.getByRole('button', { name: 'Power off' })).toBeVisible({
    timeout: POWER_ON_TIMEOUT,
  })

  // The starter preset can land just after power-on and would replace a block
  // added before it.
  await expect(page.locator('[aria-label^="Comp block"]')).toBeVisible()

  await page.getByRole('button', { name: 'Add a block at row 1, column 6' }).click()
  await page.getByRole('menuitem', { name: 'Mixer', exact: true }).click()

  // Auto-wiring feeds the first input; the rest have no cable.
  const details = page.getByRole('button', { name: 'Mixer Details' })
  const dialog = page.getByRole('dialog', { name: 'Mixer Details' })
  await details.click()
  const phase = dialog.getByRole('button', { name: /^Invert phase, / })
  await expect(phase).toHaveCount(4)
  await expect(phase.nth(0)).toBeEnabled()
  await expect(phase.nth(1)).toBeDisabled()

  await expect(phase.nth(0)).toHaveAttribute('aria-pressed', 'false')
  await phase.nth(0).click()
  await expect(phase.nth(0)).toHaveAttribute('aria-pressed', 'true')

  // Let the history debounce commit the flip as its own step.
  await page.waitForTimeout(500)
  // The closed dialog leaves a mark on its button.
  await dialog.getByRole('button', { name: 'Close' }).last().click()
  await expect(details).toContainText('Ø')
  await page.getByRole('button', { name: 'Undo', exact: true }).first().click()
  // Undo rebuilds the rig, which closes the inspector.
  await expect(details).toHaveCount(0)
  await page.locator('[aria-label^="Mixer block"]').last().click()
  await expect(details).not.toContainText('Ø')
  await details.click()
  await expect(phase.nth(0)).toHaveAttribute('aria-pressed', 'false')
})

/** The strips' meters come from the core, so this covers mute end to end. */
test('mutes a mixer input from its channel strip', async ({ page, browserName }) => {
  // A steady tone for a guitar: the meters sample too rarely to always catch the
  // short beeps of Chromium's fake microphone, and Firefox has no microphone here.
  await page.evaluate(() => {
    navigator.mediaDevices.getUserMedia = async () => {
      const context = new AudioContext()
      const tone = new OscillatorNode(context, { frequency: 440 })
      const out = new MediaStreamAudioDestinationNode(context)
      tone.connect(out)
      tone.start()
      return out.stream
    }
  })
  await page
    .getByRole('dialog', { name: 'Power on' })
    .getByRole('button', { name: 'Power on' })
    .click()
  await expect(page.getByRole('button', { name: 'Power off' })).toBeVisible({
    timeout: POWER_ON_TIMEOUT,
  })
  await expect(page.locator('[aria-label^="Comp block"]')).toBeVisible()

  // The meter needs audio running, and Firefox never starts it on a CI runner with no
  // output device (see synth-midi.spec.ts).
  const audioRuns = await page.evaluate(async () => {
    const context = new AudioContext()
    const runs = await Promise.race([
      context.resume().then(() => true),
      new Promise<boolean>((resolve) => setTimeout(() => resolve(false), 5000)),
    ])
    void context.close()
    return runs
  })
  test.skip(browserName === 'firefox' && !audioRuns, 'Firefox has no audio output device here')

  // A Mixer fed by the last block of the starter preset.
  await page.getByRole('button', { name: 'Add a block at row 1, column 6' }).click()
  await page.getByRole('menuitem', { name: 'Mixer', exact: true }).click()
  await page.getByRole('button', { name: 'Mixer Details' }).click()
  const dialog = page.getByRole('dialog', { name: 'Mixer Details' })
  const strip = dialog.getByRole('group', { name: 'Reverb', exact: true })
  await expect(dialog.getByRole('button', { name: 'Mute, Input 2' })).toBeDisabled()

  const silent = strip.getByText('−∞', { exact: true })
  await expect(silent).toHaveCount(0)
  const mute = strip.getByRole('button', { name: 'Mute, Reverb' })
  await mute.click()
  await expect(mute).toHaveAttribute('aria-pressed', 'true')
  await expect(silent).toBeVisible()

  // The closed dialog leaves a mark on its button.
  await dialog.getByRole('button', { name: 'Close' }).last().click()
  await expect(page.getByRole('button', { name: 'Mixer Details' })).toContainText('M')
})
