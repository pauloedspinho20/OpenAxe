import { test, expect } from '@playwright/test'

/**
 * MIDI notes into a synth block (issue #593), end to end in a real browser:
 * a mocked Web MIDI input -> midiAccess -> the GraphRig's synth sink -> the
 * rig worklet -> the WASM core's synth block -> audible output.
 *
 * The rig is built in the page from the app's own modules (Vite serves them)
 * rather than through the grid UI, so the audio can be measured directly;
 * synth-panel.spec.ts covers the palette and panel.
 */

declare global {
  interface Window {
    __fakeMidiInput?: {
      onmidimessage: ((event: { data: Uint8Array; timeStamp: number }) => void) | null
    }
  }
}

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => {
    localStorage.setItem('openaxe:factory-setup-dismissed', '1')
    localStorage.setItem('openaxe:onboarding-dismissed', '1')
    // A fake MIDI port; the test plays it through window.__fakeMidiInput.
    const input = { id: 'e2e-keys', name: 'E2E Keys', manufacturer: '', onmidimessage: null }
    window.__fakeMidiInput = input
    Object.defineProperty(navigator, 'requestMIDIAccess', {
      configurable: true,
      value: async () => ({ inputs: new Map([[input.id, input]]), onstatechange: null }),
    })
  })
  await page.goto('/')
})

test('a Web MIDI note plays the synth block and its note-off releases it', async ({ page }) => {
  // A real click gives the page the user activation AudioContext.resume needs.
  await page.mouse.click(2, 2)
  const levels = await page.evaluate(async () => {
    const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))
    const { GraphRig } = await import('/src/engine/GraphRig.ts')
    const midi = await import('/src/midi/midiAccess.ts')

    const ctx = new AudioContext()
    await ctx.resume()
    const rig = await GraphRig.create(ctx)
    const synth = await rig.addBlock('synth', 0, 0)
    rig.connect({ blockId: 'IN', port: 0 }, { blockId: synth, port: 0 })
    rig.connect({ blockId: synth, port: 0 }, { blockId: 'OUT', port: 0 })
    rig.setSynthConfig(synth, 8, 0) // note source: MIDI

    // Pull the worklet through an analyser into a muted sink.
    const analyser = ctx.createAnalyser()
    analyser.fftSize = 2048
    const mute = ctx.createGain()
    mute.gain.value = 0
    rig.outputNode.connect(analyser)
    analyser.connect(mute)
    mute.connect(ctx.destination)
    const rms = () => {
      const buf = new Float32Array(analyser.fftSize)
      analyser.getFloatTimeDomainData(buf)
      let sum = 0
      for (const v of buf) sum += v * v
      return Math.sqrt(sum / buf.length)
    }

    await midi.requestMidiAccess()
    const input = window.__fakeMidiInput
    if (!input?.onmidimessage) throw new Error('midiAccess did not bind the fake input')

    await sleep(400)
    const before = rms()
    input.onmidimessage({ data: new Uint8Array([0x90, 57, 100]), timeStamp: performance.now() })
    await sleep(400)
    const during = rms()
    input.onmidimessage({ data: new Uint8Array([0x80, 57, 0]), timeStamp: performance.now() })
    await sleep(1500)
    const after = rms()
    await rig.dispose()
    await ctx.close()
    return { before, during, after }
  })

  expect(levels.before).toBeLessThan(1e-4)
  expect(levels.during).toBeGreaterThan(1e-2)
  expect(levels.after).toBeLessThan(levels.during / 100)
})
