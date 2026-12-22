// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { RigWorkletNode } from './RigWorkletNode'

async function makeRig(state: AudioContextState) {
  const sent: Record<string, any>[] = []
  const port = {
    onmessage: null as ((e: { data: unknown }) => void) | null,
    postMessage: (message: Record<string, any>) => sent.push(message),
  }
  const node = { port, context: { state } }
  vi.stubGlobal(
    'AudioWorkletNode',
    class {
      constructor() {
        return node
      }
    },
  )
  vi.spyOn(WebAssembly, 'compileStreaming').mockResolvedValue({} as WebAssembly.Module)
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ clone: () => ({}) }))
  const rig = await RigWorkletNode.create({
    audioWorklet: { addModule: vi.fn().mockResolvedValue(undefined) },
  } as unknown as AudioContext)
  sent.length = 0
  const answer = (index: number, reply: object) =>
    port.onmessage!({ data: { id: sent[index]!.id, ...reply } })
  return { rig, sent, answer }
}

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('RigWorkletNode loads (issue #730)', () => {
  it('leaves them to the audio thread while audio runs, and nudges until all are in', async () => {
    const { rig, sent, answer } = await makeRig('running')
    vi.useFakeTimers()
    const model = rig.loadModel('b1', '{}')
    const ir = rig.loadIrStaged('b2', new Float32Array(4))
    expect(sent.map((m) => [m.type, m.live, m.stage])).toEqual([
      ['loadModel', true, undefined],
      ['loadIr', true, true],
    ])
    answer(1, { ok: true })
    await ir
    vi.advanceTimersByTime(500)
    expect(sent.slice(2).map((m) => m.type)).toEqual(['nudgeLoads', 'nudgeLoads'])
    answer(0, { ok: true, info: { slimmable: false } })
    await model
    vi.advanceTimersByTime(1000)
    expect(sent).toHaveLength(4)
  })

  it('loads at once when audio is not running', async () => {
    const { rig, sent, answer } = await makeRig('suspended')
    const load = rig.loadModel('b1', '{}')
    expect(sent[0]).not.toHaveProperty('live')
    answer(0, { ok: false, error: 'the core rejected this model file' })
    await expect(load).rejects.toThrow('rejected')
  })
})
