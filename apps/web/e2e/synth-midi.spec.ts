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

test('a Web MIDI note plays the synth block and its note-off releases it', async ({
  page,
  browserName,
}) => {
  // A real click gives the page the user activation AudioContext.resume needs.
  await page.mouse.click(2, 2)
  const levels = await page.evaluate(async () => {
    const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))
    // Each setup step is bounded and named, so a hang reports WHICH step
    // stalled (and the AudioContext state) instead of a bare 60s test timeout.
    // The Firefox leg of the dev-push matrix has hung here in CI with no console
    // output, and the trace alone cannot say where.
    let ctx: AudioContext | undefined
    const step = <T>(name: string, work: Promise<T>, ms: number): Promise<T> =>
      Promise.race([
        work,
        new Promise<never>((_, reject) =>
          setTimeout(
            () => reject(new Error(`stalled at "${name}" after ${ms}ms (ctx.state=${ctx?.state})`)),
            ms,
          ),
        ),
      ])
    ctx = new AudioContext()
    const resumed = ctx.resume()
    const { GraphRig } = await step('import GraphRig', import('/src/engine/GraphRig.ts'), 20_000)
    const midi = await step('import midiAccess', import('/src/midi/midiAccess.ts'), 20_000)
    // The test measures rendered audio, which needs a running context. On the
    // headless Firefox CI runner resume() stays pending with ctx.state
    // 'suspended' for the whole budget (the dev-push Firefox leg, 11-15 Dec;
    // an earlier-resume + autoplay-pref attempt did not change it), most likely
    // because there is no audio output device. The app's own power-on never
    // awaits resume(), so it is unaffected. Report it and let the test skip.
    const running = await Promise.race([resumed.then(() => true), sleep(10_000).then(() => false)])
    if (!running) {
      const state = ctx.state
      void ctx.close()
      return { noAudio: state }
    }
    const rig = await step('GraphRig.create (worklet + WASM)', GraphRig.create(ctx), 20_000)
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

    await step('requestMidiAccess', midi.requestMidiAccess(), 5_000)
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

  if ('noAudio' in levels) {
    test.skip(
      browserName === 'firefox',
      `Firefox AudioContext never started on this runner (state=${levels.noAudio}); no audio output device`,
    )
    throw new Error(`AudioContext never started (state=${levels.noAudio})`)
  }
  expect(levels.before).toBeLessThan(1e-4)
  expect(levels.during).toBeGreaterThan(1e-2)
  expect(levels.after).toBeLessThan(levels.during / 100)
})

test('real-browser WASM Synth block meets the 48 kHz / 128-frame real-time CPU budget', async ({
  page,
  browserName,
}) => {
  const bench = await page.evaluate(async () => {
    const wasmBytes = await fetch('/wasm-core/openaxe_core.wasm').then((r) => r.arrayBuffer())
    const glueUrl = '/wasm-core/' + 'openaxe_core.js'
    const glue = (await Function('u', 'return import(u)')(glueUrl)) as {
      default: (opts: Record<string, unknown>) => Promise<Record<string, unknown>>
    }
    const mod = (await glue.default({
      instantiateWasm(imports: WebAssembly.Imports, success: (inst: WebAssembly.Instance) => void) {
        WebAssembly.instantiate(wasmBytes, imports).then((r) => success(r.instance))
        return {}
      },
    })) as {
      _openaxe_graph_create: () => number
      _openaxe_graph_destroy: (g: number) => void
      _openaxe_reset: (g: number, fs: number, maxFrames: number) => void
      _openaxe_add_block: (g: number, kind: number, row: number, col: number) => number
      _openaxe_connect: (g: number, fb: number, fp: number, tb: number, tp: number) => number
      _openaxe_set_param: (g: number, b: number, idx: number, val: number) => void
      _openaxe_set_synth_block_config: (g: number, b: number, field: number, val: number) => void
      _openaxe_synth_block_midi: (g: number, ptr: number, size: number, offset: number) => void
      _openaxe_process: (
        g: number,
        inPtrs: number,
        inCh: number,
        outPtrs: number,
        outCh: number,
        frames: number,
      ) => void
      _malloc: (n: number) => number
      _free: (p: number) => void
      HEAPF32: Float32Array
      HEAPU32: Uint32Array
      HEAPU8: Uint8Array
    }

    const FS = 48000
    const BLOCK = 128
    const SECONDS = 10
    const BLOCKS = Math.floor((FS * SECONDS) / BLOCK)

    const g = mod._openaxe_graph_create()
    mod._openaxe_reset(g, FS, BLOCK)
    const synth = mod._openaxe_add_block(g, 23, 0, 0) // OPENAXE_BLOCK_SYNTH
    mod._openaxe_connect(g, -1, 0, synth, 0)
    mod._openaxe_connect(g, synth, 0, -2, 0)
    // Enable all 3 oscillators + noise + character drive:
    mod._openaxe_set_param(g, synth, 4, 0.5) // osc3_level
    mod._openaxe_set_param(g, synth, 5, 0.1) // noise_level
    mod._openaxe_set_param(g, synth, 27, 0.5) // character

    const inL = mod._malloc(BLOCK * 4)
    const inR = mod._malloc(BLOCK * 4)
    const outL = mod._malloc(BLOCK * 4)
    const outR = mod._malloc(BLOCK * 4)
    const inPtrs = mod._malloc(8)
    const outPtrs = mod._malloc(8)
    const midiBuf = mod._malloc(4)
    mod.HEAPU32[inPtrs >> 2] = inL
    mod.HEAPU32[(inPtrs >> 2) + 1] = inR
    mod.HEAPU32[outPtrs >> 2] = outL
    mod.HEAPU32[(outPtrs >> 2) + 1] = outR

    // Synthetic E3 guitar note input (164.81 Hz + harmonics)
    const totalSamples = BLOCKS * BLOCK
    const guitarSignal = new Float32Array(totalSamples)
    for (let i = 0; i < totalSamples; i++) {
      const t = i / FS
      const env = Math.exp(-1.2 * (t % 1.0))
      guitarSignal[i] =
        0.25 *
        env *
        (Math.sin(2 * Math.PI * 164.81 * t) +
          0.5 * Math.sin(2 * Math.PI * 329.63 * t) +
          0.25 * Math.sin(2 * Math.PI * 494.44 * t))
    }

    // 1. MIDI-driven mode (3 oscillators + ladder drive, tracker off):
    mod._openaxe_set_synth_block_config(g, synth, 8, 0) // source = MIDI
    mod.HEAPU8[midiBuf] = 0x90
    mod.HEAPU8[midiBuf + 1] = 52
    mod.HEAPU8[midiBuf + 2] = 100
    mod._openaxe_synth_block_midi(g, midiBuf, 3, 0)
    // Warm up JIT:
    for (let b = 0; b < 32; b++) {
      mod._openaxe_process(g, inPtrs, 2, outPtrs, 2, BLOCK)
    }
    const tMidi0 = performance.now()
    for (let b = 0; b < BLOCKS; b++) {
      mod._openaxe_process(g, inPtrs, 2, outPtrs, 2, BLOCK)
    }
    const midiElapsedMs = performance.now() - tMidi0

    // 2. Guitar pitch-tracking mode (PitchTracker + 3 oscillators + ladder drive):
    mod._openaxe_set_synth_block_config(g, synth, 8, 1) // source = Input pitch
    mod._openaxe_set_synth_block_config(g, synth, 12, 0) // profile = Guitar
    const tPitch0 = performance.now()
    for (let b = 0; b < BLOCKS; b++) {
      const slice = guitarSignal.subarray(b * BLOCK, (b + 1) * BLOCK)
      mod.HEAPF32.set(slice, inL >> 2)
      mod.HEAPF32.set(slice, inR >> 2)
      mod._openaxe_process(g, inPtrs, 2, outPtrs, 2, BLOCK)
    }
    const pitchElapsedMs = performance.now() - tPitch0

    const audioMs = (BLOCKS * BLOCK * 1000) / FS
    const midiPct = (100 * midiElapsedMs) / audioMs
    const pitchPct = (100 * pitchElapsedMs) / audioMs

    mod._free(inL)
    mod._free(inR)
    mod._free(outL)
    mod._free(outR)
    mod._free(inPtrs)
    mod._free(outPtrs)
    mod._free(midiBuf)
    mod._openaxe_graph_destroy(g)

    return { midiPct, pitchPct }
  })

  // Log measured WASM figures in test stdout and assert comfortable real-time margin.
  // eslint-disable-next-line no-console
  console.log(
    `[WASM Synth CPU @ 48kHz/128] MIDI 3-osc: ${bench.midiPct.toFixed(2)}% | Guitar Pitch+3-osc: ${bench.pitchPct.toFixed(2)}%`,
  )
  // Playwright's Firefox never runs its optimising WASM compiler (docs/known-issues.md), so
  // its figures track the CI machine (29-62% for the same code), not the synth. There the
  // block only has to keep up with real time; Chromium and WebKit hold the CPU budget.
  const unoptimised = browserName === 'firefox'
  expect(bench.midiPct).toBeLessThan(unoptimised ? 100 : 10)
  expect(bench.pitchPct).toBeLessThan(unoptimised ? 100 : 20)
})
