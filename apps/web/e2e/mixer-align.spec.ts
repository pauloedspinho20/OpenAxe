import { test, expect } from '@playwright/test'

/** wasm engine init + AudioWorklet registration - generous under parallel cross-browser load. */
const POWER_ON_TIMEOUT = 30000
/** It records a second of audio, which takes longer where the engine can't keep up. */
const ALIGN_TIMEOUT = 30000

/**
 * Align (#644) through the real engine. The guitar reaches one mixer directly and again
 * through a second mixer that makes it 3 ms late and upside down.
 */
test('aligns two mixer inputs while a signal plays', async ({ page, browserName }) => {
  test.slow()
  await page.addInitScript(() => {
    localStorage.clear()
    localStorage.setItem('openaxe:factory-setup-dismissed', '1')
    localStorage.setItem('openaxe:onboarding-dismissed', '1')
    navigator.mediaDevices.getUserMedia = async () => {
      const context = new AudioContext()
      const buffer = context.createBuffer(1, context.sampleRate * 2, context.sampleRate)
      const samples = buffer.getChannelData(0)
      for (let i = 0; i < samples.length; i++) samples[i] = Math.random() * 0.4 - 0.2
      const noise = new AudioBufferSourceNode(context, { buffer, loop: true })
      const out = new MediaStreamAudioDestinationNode(context)
      noise.connect(out)
      noise.start()
      return out.stream
    }
  })
  await page.goto('/')
  await page
    .getByRole('dialog', { name: 'Power on' })
    .getByRole('button', { name: 'Power on' })
    .click()
  await expect(page.getByRole('button', { name: 'Power off' })).toBeVisible({
    timeout: POWER_ON_TIMEOUT,
  })
  // The factory scene can land just after power-on and would replace ours.
  await expect(page.locator('[aria-label^="Comp block"]')).toBeVisible({
    timeout: POWER_ON_TIMEOUT,
  })

  // Firefox never starts audio on a CI runner with no output device.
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

  await page.evaluate(async () => {
    const path = '/src/state/graphStore.ts'
    const { useGraphStore } = await import(/* @vite-ignore */ path)
    const cable = (id: string, from: string, to: string, port: number) => ({
      id,
      from: { blockId: from, port: 0 },
      to: { blockId: to, port },
    })
    useGraphStore.getState().loadGraph(
      [
        { id: 'late', kind: 'mixer', row: 0, col: 1, params: { in0_delay: 3, in0_invert: 1 } },
        { id: 'mix', kind: 'mixer', row: 0, col: 3, params: {} },
      ],
      [
        cable('e1', 'IN', 'late', 0),
        cable('e2', 'late', 'mix', 0),
        cable('e3', 'IN', 'mix', 1),
        cable('e4', 'mix', 'OUT', 0),
      ],
      1,
      false,
    )
  })
  await page.locator('[aria-label^="Mixer block"]').last().click()
  await page.getByRole('button', { name: 'Mixer Details' }).click()
  const dialog = page.getByRole('dialog', { name: 'Mixer Details' })

  await dialog.getByRole('button', { name: 'Align inputs' }).click()
  const status = dialog.getByRole('status').filter({ hasText: 'Aligned' })
  await expect(status).toHaveText(/Input 2 delayed 3\.00 ms, phase inverted\.$/, {
    timeout: ALIGN_TIMEOUT,
  })
  await expect(
    dialog.getByRole('group', { name: 'Input 2' }).getByRole('slider', { name: 'Delay' }),
  ).toHaveAttribute('aria-valuenow', '3')

  // Measuring again with the result applied changes nothing: it listens ahead of the strips.
  await dialog.getByRole('button', { name: 'Align inputs' }).click()
  await expect(dialog.getByRole('button', { name: 'Cancel aligning' })).toBeVisible()
  await expect(status).toHaveText(/Input 2 delayed 3\.00 ms, phase inverted\.$/, {
    timeout: ALIGN_TIMEOUT,
  })
})
