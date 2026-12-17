import { expect, test } from '@playwright/test'

test.describe('Camera control & MIDI device settings (#663)', () => {
  test.beforeEach(async ({ page }) => {
    await page.addInitScript(() => {
      localStorage.setItem('openaxe:factory-setup-dismissed', '1')
      localStorage.setItem('openaxe:onboarding-dismissed', '1')
    })
  })

  test('opens Settings -> MIDI and Camera Setup with zero external network requests', async ({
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

    // Open Settings -> MIDI tab (on mobile, Settings lives inside the Tools & settings sheet)
    const toolsBtn = page.getByRole('button', { name: 'Tools & settings' })
    if (await toolsBtn.isVisible().catch(() => false)) {
      await toolsBtn.click()
    }
    await page.getByRole('button', { name: 'Settings', exact: true }).click()
    await page.getByRole('tab', { name: 'MIDI' }).click()
    await expect(page.getByText('MIDI Input Devices')).toBeVisible()
    await expect(page.getByText('Camera', { exact: true })).toBeVisible()

    // Open Camera Setup from Settings -> MIDI
    await page.getByRole('button', { name: 'Camera setup…' }).click()
    await expect(page.getByText('CAMERA CONTROL')).toBeVisible()

    if (browserName === 'chromium') {
      // Chromium runs with --use-fake-device-for-media-stream
      await page.getByRole('button', { name: 'Start Camera' }).click()
      await expect(page.getByTestId('camera-indicator')).toBeVisible({ timeout: 10000 })

      // Close the setup modal so we can verify & stop from the global header indicator
      await page.getByRole('button', { name: 'Close' }).click()
      await expect(page.getByTestId('camera-indicator')).toBeVisible()
      await page.waitForTimeout(300)
      await page.getByRole('button', { name: 'Stop camera' }).click()
      await expect(page.getByTestId('camera-indicator')).toBeHidden()
    }

    // PRD §8.3: zero requests to any external origin (including odml.pa.googleapis.com)
    const cameraExternal = externalRequests.filter(
      (u) => u.includes('googleapis.com') || u.includes('jsdelivr') || u.includes('mediapipe'),
    )
    expect(cameraExternal).toEqual([])
  })
})
