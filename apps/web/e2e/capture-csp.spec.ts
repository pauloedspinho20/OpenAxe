import { readFileSync } from 'node:fs'
import { expect, test } from '@playwright/test'

/**
 * The dev server strips the app's CSP (see vite.config.ts), so this runs a
 * hardware capture on a page that is served with the policy from index.html.
 */
const indexHtml = readFileSync(new URL('../index.html', import.meta.url), 'utf8')
const csp = /http-equiv="Content-Security-Policy"\s+content="([^"]+)"/.exec(indexHtml)?.[1]

test('hardware capture records under the production CSP', async ({ page, browserName }) => {
  test.skip(browserName !== 'chromium', 'needs a fake audio input')
  expect(csp).toBeTruthy()
  await page.route('**/csp-capture', (route) =>
    route.fulfill({
      contentType: 'text/html',
      headers: { 'Content-Security-Policy': csp! },
      body: '<!doctype html><title>Capture</title>',
    }),
  )
  await page.goto('/csp-capture')

  const result = await page.evaluate(async () => {
    const blob = URL.createObjectURL(new Blob([''], { type: 'text/javascript' }))
    const blobBlocked = await new OfflineAudioContext(1, 128, 48000).audioWorklet
      .addModule(blob)
      .then(
        () => false,
        () => true,
      )
    const modulePath = '/src/capture/hardwareCapture.ts'
    const { runWebHardwareCapture } = (await import(
      modulePath
    )) as typeof import('../src/capture/hardwareCapture')
    const captured = await runWebHardwareCapture({
      reference: new Float32Array(24000).fill(0.1),
      sampleRate: 48000,
      sendMask: 1,
      returnChannel: 0,
      sendGain: 0.1,
    })
    return { blobBlocked, length: captured.output.length }
  })

  // Shows the policy really is in force on this page.
  expect(result.blobBlocked).toBe(true)
  expect(result.length).toBe(24000)
})
