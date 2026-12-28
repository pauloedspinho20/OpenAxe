import { test, expect } from '@playwright/test'

/** A DI take from the live input to the library and back through the rig, in a real AudioContext. */
test('records the live input and plays it back', async ({ page, browserName }) => {
  test.skip(browserName !== 'chromium', 'needs an audio device; the input is an oscillator')
  await page.addInitScript(() => {
    localStorage.setItem('openaxe:factory-setup-dismissed', '1')
    localStorage.setItem('openaxe:onboarding-dismissed', '1')
    navigator.mediaDevices.getUserMedia = async () => {
      const ctx = new AudioContext()
      const tone = new OscillatorNode(ctx, { frequency: 220 })
      const out = new MediaStreamAudioDestinationNode(ctx, { channelCount: 1 })
      tone.connect(new GainNode(ctx, { gain: 0.5 })).connect(out)
      tone.start()
      return out.stream
    }
  })
  await page.goto('/')
  await page
    .getByRole('dialog', { name: 'Power on' })
    .getByRole('button', { name: 'Power on' })
    .click()
  await expect(page.getByRole('button', { name: 'Power off' })).toBeVisible({ timeout: 30_000 })

  await page.getByRole('button', { name: 'INPUT', exact: true }).click()
  const dialog = page.getByRole('dialog', { name: 'Input' })
  await dialog.getByRole('button', { name: 'Record', exact: true }).click()
  await expect(dialog.getByText('0:02 / 2:00')).toBeVisible()
  await dialog.getByRole('button', { name: 'Stop', exact: true }).click()
  await expect(dialog.getByRole('combobox', { name: 'DI Sample' })).toHaveText(
    /Recording 1 \(0:0[2-4]\)/,
  )

  // The saved file holds the tone, whole: 220 Hz at half scale with no gap or jump in it.
  const take = await page.evaluate(async () => {
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      const open = indexedDB.open('openaxe')
      open.onsuccess = () => resolve(open.result)
      open.onerror = () => reject(open.error)
    })
    const assets = db.transaction('assets').objectStore('assets')
    const read = <T>(request: IDBRequest<T>) =>
      new Promise<T>((resolve) => (request.onsuccess = () => resolve(request.result)))
    const key = (await read(assets.getAllKeys())).find((k) => String(k).startsWith('di-recording:'))
    const blob = (await read(assets.get(key!))) as Blob
    db.close()
    const bytes = await blob.arrayBuffer()
    // Decode at the WAV's own sample rate so decodeAudioData does not resample
    // (44.1 kHz on Linux CI -> 48 kHz rings at the un-faded end of the take).
    const sampleRate = new DataView(bytes).getUint32(24, true)
    const audio = await new OfflineAudioContext(1, 1, sampleRate).decodeAudioData(bytes)
    const samples = audio.getChannelData(0).subarray(Math.round(sampleRate * 0.1))
    let peak = 0
    let step = 0
    for (let i = 1; i < samples.length; i++) {
      peak = Math.max(peak, Math.abs(samples[i]!))
      step = Math.max(step, Math.abs(samples[i]! - samples[i - 1]!))
    }
    return {
      channels: audio.numberOfChannels,
      seconds: audio.duration,
      sampleRate,
      peak,
      step,
    }
  })
  expect(take.channels).toBe(1)
  expect(take.seconds).toBeGreaterThan(2)
  expect(take.peak).toBeGreaterThan(0.4)
  expect(take.peak).toBeLessThan(0.6)
  // A 220 Hz sine at 0.5 moves by at most (0.5 * 2π * 220) / sampleRate per sample (~0.0157 at 44.1 kHz).
  expect(take.step).toBeLessThan(((0.5 * 2 * Math.PI * 220) / take.sampleRate) * 1.4)

  await dialog.getByRole('button', { name: 'Play', exact: true }).click()
  await expect(dialog.getByText('Playing DI. Live input muted.')).toBeVisible()
})
