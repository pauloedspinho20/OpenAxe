import { expect, test } from '@playwright/test'

test.describe('Camera control & MIDI device settings (#663)', () => {
  test.beforeEach(async ({ page }) => {
    await page.addInitScript(() => {
      localStorage.setItem('openaxe:factory-setup-dismissed', '1')
      localStorage.setItem('openaxe:onboarding-dismissed', '1')
    })
  })

  test('header button toggles the camera and opens its options and settings', async ({
    page,
    browserName,
  }) => {
    const externalRequests: string[] = []
    page.on('request', (req) => {
      const url = req.url()
      if (
        !url.startsWith('http://localhost:') &&
        !url.startsWith('http://127.0.0.1:') &&
        !url.startsWith('data:') &&
        !url.startsWith('blob:')
      ) {
        externalRequests.push(url)
      }
    })

    await page.goto('/')
    const powerBtn = page.getByRole('button', { name: /Power on/i })
    if (await powerBtn.isVisible().catch(() => false)) {
      await powerBtn.click()
    }

    // Right-click: the options menu, and from there Settings -> Camera.
    const camera = page.getByRole('button', { name: 'Camera', exact: true })
    await camera.click({ button: 'right' })
    const menu = page.getByRole('dialog', { name: 'Camera options' })
    await expect(menu).toBeVisible()
    await menu.getByRole('button', { name: 'Camera settings…' }).click()
    await expect(menu).toBeHidden()
    await expect(page.getByRole('tabpanel', { name: 'Camera' })).toBeVisible()
    await page.getByRole('tab', { name: 'MIDI' }).click()
    await expect(page.getByText('MIDI Input Devices')).toBeVisible()
    await page.getByRole('button', { name: 'Close', exact: true }).click()

    if (browserName === 'chromium') {
      // Chromium runs with --use-fake-device-for-media-stream
      await expect(camera).toHaveAttribute('aria-pressed', 'false')
      await camera.click()
      await expect(camera).toHaveAttribute('title', /Turn the camera off/, { timeout: 30_000 })
      await camera.click()
      await expect(camera).toHaveAttribute('aria-pressed', 'false')
    }

    // PRD §8.3: zero requests to any external origin (including odml.pa.googleapis.com)
    const cameraExternal = externalRequests.filter(
      (u) => u.includes('googleapis.com') || u.includes('jsdelivr') || u.includes('mediapipe'),
    )
    expect(cameraExternal).toEqual([])
  })

  // The app used to show a running camera that tracked nothing, so this runs the
  // real models on Chromium's test picture. Needs `pnpm models`.
  test('loads every model and processes frames, with nothing sent out', async ({
    page,
    context,
    request,
  }, testInfo) => {
    test.skip(testInfo.project.name !== 'chromium-desktop', 'needs a fake camera; slow elsewhere')
    const model = await request.get('/mediapipe/models/hand_landmarker.task')
    const haveModels = !(model.headers()['content-type'] ?? '').includes('text/html')
    test.skip(!haveModels && !process.env.CI, 'run `pnpm --filter @openaxe/web models` first')
    test.setTimeout(150_000)

    // On the context, so requests made by the vision worker count too.
    const outside: string[] = []
    context.on('request', (req) => {
      if (/googleapis|gstatic|jsdelivr|unpkg/.test(req.url())) outside.push(req.url())
    })

    await page.goto('/')
    await page.getByRole('button', { name: /Power on/i }).click()
    await page.getByRole('button', { name: 'Settings', exact: true }).click()
    await page.getByRole('tab', { name: 'Camera' }).click()
    await page.getByRole('button', { name: 'Start Camera' }).click()

    // Frame rate, latency, quality, then where the models run.
    await expect(page.getByText(/^[1-9]\d* fps · \d+ ms · \w+ · (GPU|CPU)/)).toBeVisible({
      timeout: 120_000,
    })
    // There is nobody in the test picture, and the player is told so.
    await expect(page.getByText(/The camera can't see you/)).toBeVisible({ timeout: 20_000 })
    await expect(page.getByText(/The camera is on, but/)).toBeHidden()
    expect(outside).toEqual([])
  })
})
