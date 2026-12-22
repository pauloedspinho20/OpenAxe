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
import { beforeAll, describe, expect, it } from 'vitest'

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
        const buffer = () => [new Float32Array(128), new Float32Array(128)]
        rig.process([buffer()], [buffer()])
        scope.currentFrame += 128
      }
    }
    expect(await status()).toBeNull()
    // 24: OPENAXE_BLOCK_LOOPER
    await rig.handleMessage({ id: 1, type: 'addBlock', block: 'l', kind: 24, row: 0, col: 0 })
    run(4)
    const press = (command: number, frame?: number) =>
      rig.handleMessage({ type: 'looperPedal', command, pressed: true, hasRelease: false, frame })
    await press(0, 512 + 300)
    run(20)
    await press(1, 512 + 300 + 10_007)
    run(100)
    expect((await status())?.slice(0, 1)).toEqual([2])
    expect((await status())?.[2]).toBe(10_007)
    await press(5) // clear, at once
    run(10)
    expect((await status())?.[0]).toBe(0)
    scope.currentFrame = 0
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
