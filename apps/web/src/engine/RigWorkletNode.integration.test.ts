// @vitest-environment node
//
// Integration test for the Web<->WASM ABI boundary (issue #80). The existing
// connect.test.ts only stubs the worklet and checks message *shape*; this test
// loads the REAL openaxe_core module and drives the worklet's actual
// message handler, so a renamed field or wrong encoding fails loudly instead of
// silently at runtime.
//
// It stubs the handful of AudioWorkletGlobalScope globals the worklet module
// touches, instantiates the committed WASM, and calls handleMessage directly.
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { beforeAll, describe, expect, it, vi } from 'vitest'
import { LOOP_TRANSFER, WebLoopFiles } from '../looper/loopFiles'
import { getCachedAsset } from './assetCache'

const WORKLET_URL = new URL('../../public/wasm-core/openAxeRigWorklet.js', import.meta.url)
const WASM_PATH = fileURLToPath(
  new URL('../../public/wasm-core/openaxe_core.wasm', import.meta.url),
)

// AudioWorkletGlobalScope globals the worklet references at import / construct time.
// The worklet registers (not exports) its processor class, so capture it here.
let capturedClass: any = null
;(globalThis as unknown as Record<string, unknown>).AudioWorkletProcessor = class {
  port = {
    onmessage: null as ((e: { data: unknown }) => void) | null,
    postMessage: (_m: unknown) => {},
  }
}
;(globalThis as unknown as Record<string, unknown>).registerProcessor = (
  _name: string,
  klass: any,
) => {
  capturedClass = klass
}
;(globalThis as unknown as Record<string, unknown>).sampleRate = 48000
;(globalThis as unknown as Record<string, unknown>).currentFrame = 0

// The committed WASM was built with an Emscripten that calls
// Memory.prototype.toResizableBuffer() unconditionally; some Node builds lack
// it. It's only used to fetch the backing ArrayBuffer, so polyfill it.
if (
  typeof (WebAssembly.Memory.prototype as unknown as { toResizableBuffer?: unknown })
    .toResizableBuffer !== 'function'
) {
  ;(
    WebAssembly.Memory.prototype as unknown as { toResizableBuffer: () => ArrayBuffer }
  ).toResizableBuffer = function (this: WebAssembly.Memory) {
    return this.buffer
  }
}

interface RigProc {
  module: Record<string, any>
  graph: unknown
  ready: Promise<void>
  blockByJs: Map<string, number>
  edgeByJs: Map<string, number>
  port: { postMessage: (m: unknown) => void }
  handleMessage: (m: Record<string, unknown>) => Promise<void>
  process: (inputs: Float32Array[][], outputs: Float32Array[][]) => boolean
}

async function makeProcessor(): Promise<{ proc: RigProc; replies: any[] }> {
  // RigWorkletNode stream-compiles on the main thread and hands the worklet a
  // compiled WebAssembly.Module (not raw bytes) - mirror that contract here.
  const wasmModule = await WebAssembly.compile(readFileSync(WASM_PATH))
  await import(WORKLET_URL.href)
  const proc = new capturedClass({ processorOptions: { wasmModule } }) as RigProc
  const replies: any[] = []
  proc.port.postMessage = (m: unknown) => replies.push(m)
  await proc.ready
  return { proc, replies }
}

describe('Web->WASM ABI boundary (real core)', () => {
  let proc: RigProc
  let replies: any[]
  beforeAll(async () => {
    const made = await makeProcessor()
    proc = made.proc
    replies = made.replies
  })

  it('addBlock message creates a real core block', async () => {
    await proc.handleMessage({ id: 1, type: 'addBlock', block: 'd1', kind: 7, row: 0, col: 0 })
    expect(proc.blockByJs.get('d1')).toBeGreaterThanOrEqual(0)
  })

  it('places Looper presses at the frame they name, across blocks', async () => {
    const { proc: rig, replies: out } = await makeProcessor()
    const status = async () => {
      await rig.handleMessage({ id: 9, type: 'looperStatus' })
      return out.at(-1).looperStatus as number[] | null
    }
    const scope = globalThis as unknown as { currentFrame: number }
    const run = (blocks: number) => {
      for (let i = 0; i < blocks; i++) {
        const wave = Float32Array.from({ length: 128 }, (_, n) =>
          Math.sin((scope.currentFrame + n) * 0.05),
        )
        rig.process([[wave, wave.map((v) => -v)]], [[new Float32Array(128), new Float32Array(128)]])
        scope.currentFrame += 128
      }
    }
    expect(await status()).toBeNull()
    // 24: OPENAXE_BLOCK_LOOPER
    await rig.handleMessage({ id: 1, type: 'addBlock', block: 'l', kind: 24, row: 0, col: 0 })
    const wire = { type: 'connect', fromPort: 0, toPort: 0 }
    await rig.handleMessage({ ...wire, id: 2, fromId: 'IN', toId: 'l', edgeId: 'a' })
    await rig.handleMessage({ ...wire, id: 3, fromId: 'l', toId: 'OUT', edgeId: 'b' })
    run(4)
    const press = (command: number, frame?: number) =>
      rig.handleMessage({ type: 'looperPedal', command, pressed: true, hasRelease: false, frame })
    await press(0, 512 + 300)
    run(20)
    await press(1, 512 + 300 + 10_007)
    run(100)
    expect((await status())?.slice(0, 1)).toEqual([2])
    expect((await status())?.[2]).toBe(10_007)

    // Out in pieces and back in, bit for bit (#717), as looper/loopFiles.ts does it.
    const files = new WebLoopFiles({
      sampleRate: 48000,
      transfer: async (op, offset = 0, frames = 0, audio) => {
        const type = 'loopTransfer'
        await rig.handleMessage({ id: 9, type, op: LOOP_TRANSFER[op], offset, frames, audio })
        run(4) // a fade in the Looper goes on
        return out.at(-1).loop
      },
    })
    expect((await status())?.[9]).toBe(1) // not saved
    expect(await files.save('loop:a')).toEqual({ frames: 10_007, sampleRate: 48000 })
    run(1)
    expect((await status())?.[9]).toBe(0)
    expect((await status())?.[0]).toBe(2) // still playing

    await press(5) // clear, at once
    run(10)
    expect((await status())?.[0]).toBe(0)
    await expect(files.save('loop:b')).rejects.toMatchObject({ reason: 'empty' })

    await files.load('loop:a', { bars: 3, numerator: 7, denominator: 8 })
    run(1)
    // Stopped, at the top, as long as it was and in the library.
    expect((await status())?.slice(0, 3)).toEqual([4, 0, 10_007])
    expect((await status())?.[9]).toBe(0)
    expect((await status())?.slice(10)).toEqual([0, 3, 7, 8, 0])
    await files.save('loop:b')
    const bytes = async (id: string) =>
      new Uint8Array(await (await getCachedAsset(id))!.arrayBuffer())
    expect(await bytes('loop:b')).toEqual(await bytes('loop:a'))
    expect((await bytes('loop:a')).subarray(3000, 3400).some(Boolean)).toBe(true)
    await press(5)
    run(10)

    // With Sync (#718): one bar at 240 BPM is 48000 frames, counted in, then recorded.
    await rig.handleMessage({ type: 'setParam', block: 'l', key: 'sync', value: 1 })
    await rig.handleMessage({ type: 'metronome', op: 'setBpm', bpm: 240 })
    run(2)
    await press(0)
    run(1)
    expect((await status())?.[0]).toBe(5)
    expect((await status())?.[10]).toBe(4)
    run(375) // to the bar line, and 128 frames past it
    expect((await status())?.slice(0, 3)).toEqual([1, 128, 128])
    run(300)
    await press(1)
    run(100)
    expect((await status())?.[0]).toBe(2)
    expect((await status())?.[2]).toBe(48_000)
    expect((await status())?.slice(11)).toEqual([1, 4, 4, 0])
    scope.currentFrame = 0
  })

  it('limits what the global mixer puts out once it is switched on (#723)', async () => {
    const rig = (await makeProcessor()).proc
    await rig.handleMessage({ type: 'addBlock', block: 'm', kind: 2, row: 0, col: 0 })
    await rig.handleMessage({ type: 'connect', fromId: 'IN', fromPort: 0, toId: 'm', toPort: 0 })
    await rig.handleMessage({ type: 'connect', fromId: 'm', fromPort: 0, toId: 'OUT', toPort: 0 })
    let frame = 0
    const peak = () => {
      let max = 0
      for (let quantum = 0; quantum < 200; quantum++) {
        const input = Float32Array.from({ length: 128 }, () => 3 * Math.sin(frame++ * 0.05))
        const left = new Float32Array(128)
        const right = new Float32Array(128)
        rig.process([[input]], [[left, right]])
        if (quantum >= 50) max = Math.max(max, ...left.map(Math.abs), ...right.map(Math.abs))
      }
      return max
    }
    expect(peak()).toBeGreaterThan(2)
    await rig.handleMessage({ type: 'globalMixer', op: 'setLimiter', enabled: true })
    const limited = peak()
    expect(limited).toBeLessThan(10 ** (-1 / 20) + 0.001)
    expect(limited).toBeGreaterThan(0.85)
    await rig.handleMessage({ type: 'globalMixer', op: 'setLimiter', enabled: false })
    expect(peak()).toBeGreaterThan(2)
  })

  it('connect message drives a real core edge and round-trips', async () => {
    await proc.handleMessage({
      id: 2,
      type: 'connect',
      fromId: 'IN',
      fromPort: 0,
      toId: 'd1',
      toPort: 0,
      edgeId: 'e1',
    })
    const reply = replies.find((r) => r.id === 2)
    expect(reply?.ok).toBe(true)
    // The core accepted the edge (edgeByJs only gets set on _openaxe_connect >= 0).
    expect(proc.edgeByJs.get('e1')).toBeGreaterThanOrEqual(0)
  })

  it('setParam message reaches the C ABI with the resolved index and value', async () => {
    const mod = proc.module
    // Read a real param symbol from the core so we send a key the worklet can resolve.
    const namePtr = mod._malloc(4)
    const symPtr = mod._malloc(4)
    const minPtr = mod._malloc(4)
    const maxPtr = mod._malloc(4)
    const unitPtr = mod._malloc(4)
    mod._openaxe_block_param_info(
      proc.graph,
      proc.blockByJs.get('d1'),
      0,
      namePtr,
      symPtr,
      minPtr,
      maxPtr,
      unitPtr,
    )
    const symbol = mod.UTF8ToString(mod.HEAPU32[symPtr >> 2])
    mod._free(namePtr)
    mod._free(symPtr)
    mod._free(minPtr)
    mod._free(maxPtr)
    mod._free(unitPtr)
    expect(symbol).toBeTruthy()

    // Spy on the C ABI call to prove the message fields reached it.
    let captured: any[] | null = null
    const orig = mod._openaxe_set_param
    mod._openaxe_set_param = (...args: any[]) => {
      captured = args
      return orig.apply(mod, args)
    }

    await proc.handleMessage({ id: 3, type: 'setParam', block: 'd1', key: symbol, value: 0.5 })

    expect(captured).not.toBeNull()
    expect(captured![0]).toBe(proc.graph)
    expect(captured![1]).toBe(proc.blockByJs.get('d1'))
    expect(captured![2]).toBe(0) // index resolved for the symbol at index 0
    expect(captured![3]).toBeCloseTo(0.5)
  })

  it('catches a renamed connect field (regression guard)', async () => {
    // fromId renamed to `from` - the worklet must reject, not silently accept.
    await proc.handleMessage({
      id: 4,
      type: 'connect',
      from: 'IN',
      fromPort: 0,
      toId: 'd1',
      toPort: 0,
      edgeId: 'e2',
    })
    const reply = replies.find((r) => r.id === 4)
    expect(reply?.ok).toBe(false)
    expect(proc.edgeByJs.has('e2')).toBe(false)
  })
})

describe('preset switch with no audio running', () => {
  /** Stage a rig holding one block and commit it, without ever calling process(). */
  async function stageAndCommit(
    { proc, replies }: Awaited<ReturnType<typeof makeProcessor>>,
    block: string,
    idle: boolean,
  ) {
    await proc.handleMessage({ id: 100, type: 'stageBegin' })
    await proc.handleMessage({
      ...{ id: 101, type: 'addBlock', stage: true },
      ...{ block, kind: 7, row: 0, col: 0 },
    })
    await proc.handleMessage({ id: 102, type: 'stageCommit', fadeMs: 25, drainMs: 500, idle })
    return replies.findLast((r) => r.id === 102)
  }

  it('completes every switch, and sends later edits to the new rig', async () => {
    const made = await makeProcessor()
    const { proc } = made
    // The third follows one that was left in flight when audio stopped.
    expect(await stageAndCommit(made, 'a', true)).toMatchObject({ ok: true })
    expect(await stageAndCommit(made, 'b', false)).toMatchObject({ ok: true })
    expect(await stageAndCommit(made, 'c', false)).toMatchObject({ ok: false, busy: true })
    expect(await stageAndCommit(made, 'c', true)).toMatchObject({ ok: true })

    await proc.handleMessage({ id: 103, type: 'addBlock', block: 'd', kind: 7, row: 0, col: 1 })
    const ids = ['c', 'd'].map((js) => proc.blockByJs.get(js)!)
    // One engine holds both: on the old one, 'd' would take the id 'c' has.
    expect(new Set(ids).size).toBe(2)
    for (const id of ids) {
      expect(proc.module._openaxe_block_param_count(proc.graph, id)).toBeGreaterThan(0)
    }
  })
})

describe('loading while audio runs (issue #730)', () => {
  const model = (name: string) =>
    new Uint8Array(
      readFileSync(
        fileURLToPath(
          new URL(
            `../../../../packages/core/third_party/nam-core/example_models/${name}`,
            import.meta.url,
          ),
        ),
      ),
    )
  const load = (id: number, name: string, extra = {}) => {
    const bytes = model(name)
    return {
      ...{ id, type: 'loadModel', block: 'amp', live: true },
      ...{ bytes: bytes.buffer, byteLength: bytes.byteLength, ...extra },
    }
  }

  type Made = Awaited<ReturnType<typeof makeProcessor>> & {
    n: number
    run: (quanta: number) => Float32Array
  }

  async function makeRig(): Promise<Made> {
    const made = (await makeProcessor()) as Made
    made.n = 0
    made.run = (quanta) => {
      const all = new Float32Array(quanta * 128)
      for (let q = 0; q < quanta; q++) {
        const input = new Float32Array(128).map(() => 0.1 * Math.sin(made.n++ * 0.03))
        const out = [new Float32Array(128), new Float32Array(128)]
        made.proc.process([[input], []], [out, []])
        all.set(out[0]!, q * 128)
      }
      return all
    }
    const kind = 9 // OPENAXE_BLOCK_AMP
    const { proc } = made
    await proc.handleMessage({ id: 1, type: 'addBlock', block: 'amp', kind, row: 0, col: 0 })
    await proc.handleMessage({
      ...{ id: 2, type: 'connect', edgeId: 'a', fromId: 'IN', fromPort: 0 },
      ...{ toId: 'amp', toPort: 0 },
    })
    await proc.handleMessage({
      ...{ id: 3, type: 'connect', edgeId: 'b', fromId: 'amp', fromPort: 0 },
      ...{ toId: 'OUT', toPort: 0 },
    })
    return made
  }
  const reply = (made: Made, id: number) => made.replies.findLast((r) => r.id === id)
  const untilReply = (made: Made, id: number) => {
    let quanta = 0
    while (!reply(made, id) && quanta < 1000) {
      made.run(1)
      quanta++
    }
    return quanta
  }

  it('loads over many buffers, and ends up like a load done at once', async () => {
    const live = await makeRig()
    const direct = await makeRig()
    await live.proc.handleMessage(load(10, 'A2.nam', { slimSize: 0.3 }))
    await direct.proc.handleMessage(load(10, 'A2.nam', { slimSize: 0.3, live: false }))
    expect(reply(live, 10)).toBeUndefined()
    expect(untilReply(live, 10)).toBeGreaterThan(20)
    expect(reply(live, 10)).toMatchObject({ ok: true })
    expect(reply(live, 10).info).toEqual(reply(direct, 10).info)
    direct.n = live.n
    live.run(200)
    direct.run(200)
    const a = live.run(20)
    direct.n = live.n - 20 * 128
    const b = direct.run(20)
    expect(Math.max(...a.map((v, i) => Math.abs(v - b[i]!)))).toBeLessThan(1e-4)
    expect(Math.max(...a.map(Math.abs))).toBeGreaterThan(1e-3)
  })

  it('matches the loudness of captures, however they were loaded', async () => {
    const level = async (name: string, live: boolean, match: number) => {
      const rig = await makeRig()
      await rig.proc.handleMessage(load(10, name, { live }))
      if (live) untilReply(rig, 10)
      expect(reply(rig, 10)).toMatchObject({ ok: true })
      await rig.proc.handleMessage({
        ...{ type: 'setParam', block: 'amp', key: 'match_level', value: match },
      })
      rig.run(200)
      const out = rig.run(50)
      return 10 * Math.log10(out.reduce((sum, v) => sum + v * v, 0) / out.length)
    }
    const names = ['lstm.nam', 'slimmable_container.nam']
    for (const name of names) {
      const matched = await level(name, true, 1)
      expect(Math.abs(matched - (await level(name, false, 1)))).toBeLessThan(0.01)
      expect(Math.abs(matched - (await level(name, true, 0)))).toBeGreaterThan(0.5)
    }
  })

  it('oversamples what is loaded and what loads later, 25 samples late (#574)', async () => {
    const plain = await makeRig()
    const made = await makeRig()
    await plain.proc.handleMessage(load(10, 'wavenet.nam', { live: false }))
    await made.proc.handleMessage(load(10, 'wavenet.nam', { live: false }))
    await made.proc.handleMessage({ id: 11, type: 'setModelOversampling', on: true })
    expect(reply(made, 11)).toMatchObject({ ok: true })
    await made.proc.handleMessage(load(12, 'wavenet.nam'))
    untilReply(made, 12)
    expect(reply(made, 12)).toMatchObject({ ok: true })
    expect(made.proc.module._openaxe_get_model_oversampling(made.proc.graph)).toBe(1)
    plain.run(200)
    plain.n = made.n = 0
    plain.run(200)
    made.run(200)
    const now = plain.run(20)
    const later = made.run(20)
    expect(Math.max(...now.map(Math.abs))).toBeGreaterThan(1e-3)
    const apart = now.subarray(0, -25).map((v, i) => Math.abs(v - later[i + 25]!))
    expect(Math.max(...apart)).toBeLessThan(1e-3)
  })

  it('leaves the sound alone until the new model fades in', async () => {
    const rig = await makeRig()
    const still = await makeRig()
    for (const made of [rig, still]) {
      await made.proc.handleMessage(load(10, 'wavenet.nam', { live: false }))
      expect(made.proc.module._openaxe_enable_channels(made.proc.graph)).toBe(1)
      made.run(50)
    }
    await rig.proc.handleMessage(load(11, 'A2.nam', { channel: 2 }))
    for (let i = 0; i < 300; i++) expect(rig.run(1)).toEqual(still.run(1))
    expect(reply(rig, 11)).toMatchObject({ ok: true })
    await rig.proc.handleMessage(load(12, 'lstm.nam'))
    let steepest = 0
    let last = rig.run(1)[127]!
    while (!reply(rig, 12)) last = rig.run(1)[127]!
    for (const v of rig.run(60)) {
      steepest = Math.max(steepest, Math.abs(v - last))
      last = v
    }
    expect(steepest).toBeLessThan(0.02)
  })

  it('answers in order, refuses a bad file, and holds a rig switch until loads are in', async () => {
    const rig = await makeRig()
    const { proc } = rig
    const bad = new TextEncoder().encode('{"weights": [1,')
    await proc.handleMessage(load(10, 'wavenet.nam'))
    await proc.handleMessage(load(11, '../example_models/lstm.nam', { block: 'nobody' }))
    await proc.handleMessage({
      ...{ id: 12, type: 'loadModel', block: 'amp', live: true },
      ...{ bytes: bad.buffer, byteLength: bad.byteLength },
    })
    await proc.handleMessage({ id: 13, type: 'unloadModel', block: 'amp', live: true })
    await proc.handleMessage({ id: 14, type: 'stageBegin' })
    await proc.handleMessage({
      ...{ id: 15, type: 'addBlock', stage: true, block: 'amp', kind: 9, row: 0, col: 3 },
    })
    await proc.handleMessage(load(16, 'lstm.nam', { stage: true }))
    await proc.handleMessage({ id: 17, type: 'stageCommit', fadeMs: 25, drainMs: 0 })
    expect(reply(rig, 17)).toBeUndefined()
    untilReply(rig, 17)
    const order = rig.replies.map((r) => r.id).filter((id) => id >= 10)
    expect(order).toEqual([11, 14, 15, 10, 12, 13, 16, 17])
    expect(rig.replies.filter((r) => r.id >= 10 && !r.ok).map((r) => r.id)).toEqual([11, 12])
    rig.run(100)
    expect(proc.module._openaxe_block_has_model(proc.graph, proc.blockByJs.get('amp')!)).toBe(1)
  })

  it('loads at once when audio has stopped, and lets go of loads with their rig', async () => {
    const rig = await makeRig()
    const { proc } = rig
    const now = vi.spyOn(Date, 'now')
    now.mockReturnValue(1000)
    await proc.handleMessage(load(10, 'wavenet.nam'))
    rig.run(1)
    await proc.handleMessage({ type: 'nudgeLoads' })
    rig.run(1)
    now.mockReturnValue(1250)
    await proc.handleMessage({ type: 'nudgeLoads' }) // audio ran since
    now.mockReturnValue(1251)
    await proc.handleMessage({ type: 'nudgeLoads' }) // two that arrive together
    expect(reply(rig, 10)).toBeUndefined()
    now.mockReturnValue(1500)
    await proc.handleMessage({ type: 'nudgeLoads' })
    expect(reply(rig, 10)).toMatchObject({ ok: true })
    now.mockRestore()

    await proc.handleMessage({ id: 11, type: 'stageBegin' })
    await proc.handleMessage({
      ...{ id: 12, type: 'addBlock', stage: true, block: 'amp', kind: 9, row: 0, col: 0 },
    })
    await proc.handleMessage(load(13, 'wavenet.nam', { stage: true }))
    await proc.handleMessage(load(14, 'lstm.nam'))
    rig.run(3)
    await proc.handleMessage({ id: 15, type: 'stageDiscard' })
    expect(reply(rig, 13)).toMatchObject({ ok: false })
    untilReply(rig, 14)
    expect(reply(rig, 14)).toMatchObject({ ok: true })
    await proc.handleMessage(load(16, 'lstm.nam'))
    await proc.handleMessage({ id: 17, type: 'dispose' })
    expect(reply(rig, 16)).toMatchObject({ ok: false })
  })
})
