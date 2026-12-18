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

  test('the camera button opens a window that moves, resizes and closes', async ({
    page,
  }, testInfo) => {
    test.skip(testInfo.project.name !== 'chromium-desktop', 'needs the fake camera and a mouse')
    await page.goto('/')
    const powerBtn = page.getByRole('button', { name: /Power on/i })
    if (await powerBtn.isVisible().catch(() => false)) await powerBtn.click()

    const camera = page.getByRole('button', { name: 'Camera', exact: true })
    const win = page.getByRole('region', { name: 'Camera window' })
    await camera.click()
    await expect(win).toBeVisible({ timeout: 30_000 })
    await expect(win.locator('video')).toHaveJSProperty('paused', false, { timeout: 30_000 })

    // Drag the title bar.
    const before = (await win.boundingBox())!
    const grip = win.getByRole('button', { name: /Move the camera window/ })
    const g = (await grip.boundingBox())!
    await page.mouse.move(g.x + 10, g.y + g.height / 2)
    await page.mouse.down()
    await page.mouse.move(g.x - 190, g.y + g.height / 2 - 100, { steps: 5 })
    await page.mouse.up()
    const moved = (await win.boundingBox())!
    expect(Math.round(moved.x - before.x)).toBe(-200)
    expect(Math.round(moved.y - before.y)).toBe(-100)

    // Drag the corner: wider, and the picture keeps its shape.
    const handle = (await win
      .getByRole('button', { name: /Resize the camera window/ })
      .boundingBox())!
    await page.mouse.move(handle.x + 9, handle.y + 9)
    await page.mouse.down()
    await page.mouse.move(handle.x + 89, handle.y + 9, { steps: 5 })
    await page.mouse.up()
    const resized = (await win.boundingBox())!
    expect(Math.round(resized.width - moved.width)).toBe(80)
    expect(resized.height).toBeGreaterThan(moved.height)

    // Fullscreen and back.
    await win.getByRole('button', { name: 'Fullscreen' }).click()
    await expect(win).toHaveAttribute('data-fullscreen', /native|page/)
    await win.getByRole('button', { name: 'Exit fullscreen' }).click()
    await expect(win).not.toHaveAttribute('data-fullscreen')

    // Close keeps the camera on; the menu toggle brings the window back.
    await win.getByRole('button', { name: 'Close the camera window' }).click()
    await expect(win).toBeHidden()
    await expect(camera).toHaveAttribute('aria-pressed', 'true')
    await camera.click({ button: 'right' })
    await page.getByRole('switch', { name: 'Show camera window' }).click()
    await expect(win).toBeVisible()
    await page.keyboard.press('Escape')

    // Where it was left is remembered.
    const kept = (await win.boundingBox())!
    expect(Math.round(kept.x)).toBe(Math.round(resized.x))
    await camera.click()
    await expect(win).toBeHidden()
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
    const panel = page.getByRole('tabpanel', { name: 'Camera' })
    await expect(panel.getByText(/The camera can't see you/)).toBeVisible({ timeout: 20_000 })
    // Settings already shows the picture, so the floating window stays out of the way.
    await expect(page.getByRole('region', { name: 'Camera window' })).toBeHidden()
    await expect(page.getByText(/The camera is on, but/)).toBeHidden()
    expect(outside).toEqual([])
  })
})
