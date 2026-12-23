import { describe, expect, it, vi } from 'vitest'
import { IN_RAIL, OUT_RAIL, jack } from '../engine/gridConfig'
import type { NativeBlock } from './NativeBlock'
import { NativeGraphRig } from './NativeGraphRig'
import type { OpenAxeBridge, OpenAxeIdResult } from './openaxe'

/** A mock bridge recording calls, cast loosely (tests only touch what rigs use). */
function makeBridge() {
  const calls = {
    addBlock: vi.fn(async (args: { id?: string }) => ({ ok: true, id: args.id })),
    removeBlock: vi.fn(async () => ({ ok: true })),
    moveBlock: vi.fn(async () => ({ ok: true })),
    connect: vi.fn(async (): Promise<OpenAxeIdResult> => ({ ok: true, id: 'edge-x' })),
    disconnect: vi.fn(async () => ({ ok: true })),
    setParam: vi.fn(async (_args: { key: string }) => ({ ok: true })),
    loadModelJson: vi.fn(async () => ({ ok: true, result: 0 })),
    unloadModel: vi.fn(async () => ({ ok: true })),
    setBypass: vi.fn(async () => ({ ok: true })),
    setBlockTrim: vi.fn(async () => ({ ok: true })),
    loadIrWav: vi.fn(async (_args: { blockId: string; wavBase64: string }) => ({
      ok: true,
      frames: 128,
    })),
    unloadIr: vi.fn(async () => ({ ok: true })),
    setReverbAlgorithm: vi.fn(async () => ({ ok: true })),
    setDelayModel: vi.fn(async () => ({ ok: true })),
    setMasterLevel: vi.fn(async () => ({ ok: true })),
    setMasterMuted: vi.fn(async () => ({ ok: true })),
    setTunerMuted: vi.fn(async () => ({ ok: true })),
  }
  return { calls, bridge: calls as unknown as OpenAxeBridge }
}

describe('NativeGraphRig', () => {
  it('reports the rate the device opened at, for the EQ curve', () => {
    const rig = new NativeGraphRig(makeBridge().bridge)
    expect(rig.analysisSampleRate()).toBe(48000)
    rig.setAnalysisSampleRate(44100)
    expect(rig.analysisSampleRate()).toBe(44100)
  })

  it('addBlock creates a block and mirrors it to the bridge with the given id', async () => {
    const { calls, bridge } = makeBridge()
    const rig = new NativeGraphRig(bridge)

    const id = await rig.addBlock('delay', 0, 2, 'd1')
    expect(id).toBe('d1')
    expect(calls.addBlock).toHaveBeenCalledWith({ kind: 'delay', row: 0, col: 2, id: 'd1' })
    expect(rig.listBlockIds()).toEqual(['d1'])
    expect(rig.getBlockPosition('d1')).toEqual({ row: 0, col: 2 })
  })

  it('auto-generates an id when none is given', async () => {
    const { bridge } = makeBridge()
    const rig = new NativeGraphRig(bridge)
    const id = await rig.addBlock('mixer', 0, 0)
    expect(id).toMatch(/^block-/)
    expect(rig.listBlockIds()).toEqual([id])
  })

  it('connects a valid IN->block->OUT chain, mapping rails to core sentinels', async () => {
    const { calls, bridge } = makeBridge()
    const rig = new NativeGraphRig(bridge)
    await rig.addBlock('mixer', 0, 1, 'm1')

    const inEdge = rig.connect(jack(IN_RAIL), jack('m1'))
    expect(inEdge.ok).toBe(true)
    const outEdge = rig.connect(jack('m1'), jack(OUT_RAIL))
    expect(outEdge.ok).toBe(true)

    expect(calls.connect).toHaveBeenCalledWith({
      fromId: -1,
      fromPort: 0,
      toId: 'm1',
      toPort: 0,
      id: inEdge.ok ? inEdge.id : '',
    })
    expect(calls.connect).toHaveBeenCalledWith({
      fromId: 'm1',
      fromPort: 0,
      toId: -2,
      toPort: 0,
      id: outEdge.ok ? outEdge.id : '',
    })
    expect(rig.listEdgeIds()).toHaveLength(2)
  })

  it('rolls back the local edge when the bridge rejects the connect', async () => {
    const { calls, bridge } = makeBridge()
    // Bridge re-validates against the core and rejects this connect.
    calls.connect.mockResolvedValue({ ok: false, error: 'kWrongOrder' })
    const rig = new NativeGraphRig(bridge)
    await rig.addBlock('mixer', 0, 1, 'm1')

    const result = rig.connect(jack(IN_RAIL), jack('m1'))
    expect(result.ok).toBe(true) // optimistic, like GraphRig
    // The bridge rejects asynchronously; let the microtask settle.
    await new Promise((r) => setTimeout(r, 0))
    expect(rig.listEdgeIds()).toHaveLength(0)
    expect(calls.connect).toHaveBeenCalled()
  })

  it('countActiveHeavyBlocks counts loaded IRs (mirrors web GraphRig)', async () => {
    const { bridge } = makeBridge()
    const rig = new NativeGraphRig(bridge)
    await rig.addBlock('cab', 0, 1, 'c1')
    const block = rig.getBlock('c1') as unknown as NativeBlock

    expect(rig.countActiveHeavyBlocks()).toBe(0)
    block.assets.set({ id: 'ir1', name: 'IR', state: 'loaded' })
    expect(rig.countActiveHeavyBlocks()).toBe(1)
    block.assets.set(null)
    expect(rig.countActiveHeavyBlocks()).toBe(0)
  })

  it('rejects an invalid connect without touching the bridge', async () => {
    const { calls, bridge } = makeBridge()
    const rig = new NativeGraphRig(bridge)
    await rig.addBlock('mixer', 0, 1, 'm1')

    // Same block (self-connect) - invalid.
    const result = rig.connect(jack('m1'), jack('m1'))
    expect(result.ok).toBe(false)
    expect(calls.connect).not.toHaveBeenCalled()
  })

  it('disconnect removes an edge', async () => {
    const { calls, bridge } = makeBridge()
    const rig = new NativeGraphRig(bridge)
    await rig.addBlock('mixer', 0, 1, 'm1')
    const edge = rig.connect(jack(IN_RAIL), jack('m1'))
    expect(edge.ok && edge.id).toBeTruthy()
    const edgeId = edge.ok ? edge.id : ''

    rig.disconnect(edgeId)
    expect(rig.listEdgeIds()).toHaveLength(0)
    expect(calls.disconnect).toHaveBeenCalledWith({ edgeId })
  })

  it('removeBlock drops touching edges', async () => {
    const { calls, bridge } = makeBridge()
    const rig = new NativeGraphRig(bridge)
    await rig.addBlock('mixer', 0, 1, 'm1')
    rig.connect(jack(IN_RAIL), jack('m1'))
    rig.connect(jack('m1'), jack(OUT_RAIL))

    await rig.removeBlock('m1')
    expect(rig.listBlockIds()).toHaveLength(0)
    expect(rig.listEdgeIds()).toHaveLength(0)
    expect(calls.removeBlock).toHaveBeenCalledWith({ blockId: 'm1' })
  })

  it('fades the loop out before it removes the Looper (#716)', async () => {
    const { calls, bridge } = makeBridge()
    const looperPedal = vi.fn(async () => ({ ok: true }))
    const rig = new NativeGraphRig(Object.assign(bridge, { looperPedal }))
    await rig.addBlock('looper', 0, 0, 'l')
    const removed = rig.removeBlock('l')
    expect(looperPedal).toHaveBeenCalledWith({ command: 5, pressed: true, hasRelease: false })
    expect(calls.removeBlock).not.toHaveBeenCalled()
    await removed
    expect(calls.removeBlock).toHaveBeenCalledWith({ blockId: 'l' })
  })

  it('moveBlock validates against cable ordering before mirroring', async () => {
    const { calls, bridge } = makeBridge()
    const rig = new NativeGraphRig(bridge)
    await rig.addBlock('eq', 0, 1, 'e1')
    await rig.addBlock('delay', 0, 3, 'd1')
    rig.connect(jack('e1'), jack('d1'))

    // Moving e1 to the right of d1 would break the cable -> rejected.
    const bad = rig.moveBlock('e1', 0, 5)
    expect(bad.ok).toBe(false)
    expect(calls.moveBlock).not.toHaveBeenCalled()

    const good = rig.moveBlock('e1', 1, 2)
    expect(good.ok).toBe(true)
    expect(calls.moveBlock).toHaveBeenCalledWith({ blockId: 'e1', row: 1, col: 2 })
  })

  it('setBlockParams delegates each entry to the bridge by symbol', async () => {
    const { calls, bridge } = makeBridge()
    const rig = new NativeGraphRig(bridge)
    await rig.addBlock('reverb', 0, 0, 'r1')

    rig.setBlockParams('r1', { mix: 0.5, decay: '3.2' })
    expect(calls.setParam).toHaveBeenCalledWith({ blockId: 'r1', key: 'mix', value: 0.5 })
    expect(calls.setParam).toHaveBeenCalledWith({ blockId: 'r1', key: 'decay', value: 3.2 })
  })

  it('routes the reverb algorithm and delay model selects to their dedicated bridge calls', async () => {
    const { calls, bridge } = makeBridge()
    const rig = new NativeGraphRig(bridge)
    await rig.addBlock('reverb', 0, 0, 'r1')
    await rig.addBlock('delay', 0, 1, 'd1')

    rig.setBlockParams('r1', { reverbAlgorithm: 'plate', width: 120 })
    expect(calls.setReverbAlgorithm).toHaveBeenCalledWith({ blockId: 'r1', algorithm: 'plate' })
    // The rest still goes through setParam.
    expect(calls.setParam).toHaveBeenCalledWith({ blockId: 'r1', key: 'width', value: 120 })

    rig.setBlockParams('d1', { model: 'tape', time: 300 })
    expect(calls.setDelayModel).toHaveBeenCalledWith({ blockId: 'd1', model: 'tape' })
    expect(calls.setParam).toHaveBeenCalledWith({ blockId: 'd1', key: 'time', value: 300 })

    // Neither string select is sent through setParam (which would reject it).
    const paramKeys = calls.setParam.mock.calls.map((c) => (c[0] as { key: string }).key)
    expect(paramKeys).not.toContain('reverbAlgorithm')
    expect(paramKeys).not.toContain('model')
  })

  it('countActiveHeavyBlocks reflects loaded NAM models', async () => {
    const { bridge } = makeBridge()
    const rig = new NativeGraphRig(bridge)
    await rig.addBlock('amp', 0, 0, 'a1')
    await rig.addBlock('delay', 0, 1, 'd1')

    expect(rig.countActiveHeavyBlocks()).toBe(0)
    const block = rig.getBlock('a1') as unknown as {
      loadModel(json: string, s: number | undefined, i: { id: string; name: string }): Promise<void>
    }
    await block.loadModel('{"metadata":{}}', undefined, { id: 'm', name: 'M' })
    expect(rig.countActiveHeavyBlocks()).toBe(1)
  })

  it('meters each mixer input on its own', async () => {
    const { bridge } = makeBridge()
    const rig = new NativeGraphRig(bridge)
    await rig.addBlock('mixer', 0, 0, 'm1')
    await rig.addBlock('delay', 0, 1, 'd1')
    const read = (input: number) => {
      const bytes = new Uint8Array(256)
      const tap = rig.getMixerInputAnalyser('m1', input) as unknown as {
        getByteTimeDomainData(bytes: Uint8Array): void
      }
      tap.getByteTimeDomainData(bytes)
      return Math.max(...[...bytes].map((b) => Math.abs(b - 128) / 128))
    }
    rig.updateMixerInputMeters('m1', [0, 1, 0, 0])
    expect(read(0)).toBeLessThan(0.1)
    expect(read(1)).toBeGreaterThan(0.9)
    expect(rig.getMixerInputAnalyser('d1', 0)).toBeNull()

    await rig.removeBlock('m1')
    expect(rig.getMixerInputAnalyser('m1', 1)).toBeNull()
  })

  it('getBlockAnalyser returns a Web-Audio-free analyser reflecting the native peak', async () => {
    const { bridge } = makeBridge()
    const rig = new NativeGraphRig(bridge)
    await rig.addBlock('mixer', 0, 0, 'm1')

    const analyser = rig.getBlockAnalyser('m1')
    expect(analyser).not.toBeNull()
    expect(analyser).toHaveProperty('fftSize')
    expect(analyser!.getFloatTimeDomainData).toBeTypeOf('function')

    // Silent block -> meter reads near-zero peak.
    rig.updateMeter('m1', 0)
    const bytes = new Uint8Array(256)
    analyser!.getByteTimeDomainData(bytes)
    let peak = 0
    for (const b of bytes) peak = Math.max(peak, Math.abs(b - 128) / 128)
    expect(peak).toBeLessThan(0.1)

    // Full-scale block -> meter reads ~full.
    rig.updateMeter('m1', 1)
    analyser!.getByteTimeDomainData(bytes)
    peak = 0
    for (const b of bytes) peak = Math.max(peak, Math.abs(b - 128) / 128)
    expect(peak).toBeGreaterThan(0.9)

    // Unknown block -> null.
    expect(rig.getBlockAnalyser('nope')).toBeNull()
  })

  it('setBypass forwards to the bridge (issue #42)', async () => {
    const { calls, bridge } = makeBridge()
    const rig = new NativeGraphRig(bridge)
    await rig.addBlock('delay', 0, 0, 'd1')

    const block = rig.getBlock('d1') as unknown as { setBypass(bypassed: boolean): void }
    block.setBypass(true)
    expect(calls.setBypass).toHaveBeenCalledWith({ blockId: 'd1', bypassed: true })

    block.setBypass(false)
    expect(calls.setBypass).toHaveBeenCalledWith({ blockId: 'd1', bypassed: false })
  })

  it('the Input/Output knobs become core block trims, not amp calibration params', async () => {
    const { calls, bridge } = makeBridge()
    const rig = new NativeGraphRig(bridge)
    await rig.addBlock('amp', 0, 0, 'a1')

    const block = rig.getBlock('a1') as unknown as { setParams(p: Record<string, number>): void }
    block.setParams({ input_level: 0.5, output_level: 1.2, gain: 0.3 })

    // Trims go to setBlockTrim in one call...
    expect(calls.setBlockTrim).toHaveBeenCalledWith({ blockId: 'a1', input: 0.5, output: 1.2 })
    // ...and never to setParam, where they would overwrite the loaded NAM
    // model's dBu calibration instead of trimming the block.
    const paramKeys = calls.setParam.mock.calls.map((c) => (c[0] as { key: string }).key)
    expect(paramKeys).toEqual(['gain'])

    // One knob moving alone leaves the other trim untouched.
    calls.setBlockTrim.mockClear()
    block.setParams({ output_level: 0.25 })
    expect(calls.setBlockTrim).toHaveBeenCalledWith({ blockId: 'a1', output: 0.25 })
  })

  it('cab IR loading sends the file bytes to the core to decode', async () => {
    const { calls, bridge } = makeBridge()
    const rig = new NativeGraphRig(bridge)
    await rig.addBlock('cab', 0, 0, 'c1')

    const block = rig.getBlock('c1') as unknown as {
      loadIR(buffer: AudioBuffer, mix?: number, info?: { id: string; name: string }): void
      getLoadedIr(): { id: string; name: string } | null
      clearIR(): void
    }

    // What NativeAudioContext.decodeAudioData hands back: a stub carrying the
    // undecoded file bytes, since nothing on this path can decode audio.
    const bytes = new Uint8Array([0x52, 0x49, 0x46, 0x46, 1, 2, 3, 4])
    block.loadIR({ nativeFileBytes: bytes.buffer } as unknown as AudioBuffer, 1, {
      id: 'ir-1',
      name: 'A Cab',
    })
    await vi.waitFor(() => expect(calls.loadIrWav).toHaveBeenCalled())

    const args = calls.loadIrWav.mock.calls[0]?.[0]
    expect(args?.blockId).toBe('c1')
    expect(atob(args?.wavBase64 ?? '')).toBe('RIFF\x01\x02\x03\x04')
    expect(block.getLoadedIr()).toEqual({ id: 'ir-1', name: 'A Cab' })

    block.clearIR()
    expect(calls.unloadIr).toHaveBeenCalledWith({ blockId: 'c1' })
    expect(block.getLoadedIr()).toBeNull()
  })

  it('a decoded AudioBuffer with no file bytes is refused rather than sent', async () => {
    const { calls, bridge } = makeBridge()
    const rig = new NativeGraphRig(bridge)
    await rig.addBlock('cab', 0, 0, 'c2')
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})

    const block = rig.getBlock('c2') as unknown as { loadIR(buffer: AudioBuffer): void }
    block.loadIR({ length: 128, numberOfChannels: 1 } as unknown as AudioBuffer)

    expect(calls.loadIrWav).not.toHaveBeenCalled()
    expect(warn).toHaveBeenCalled()
    warn.mockRestore()
  })

  it('master level/mute and tuner mute forward to the bridge (issue #42)', () => {
    const { calls, bridge } = makeBridge()
    const rig = new NativeGraphRig(bridge)

    rig.setMasterLevel(0.5)
    expect(calls.setMasterLevel).toHaveBeenCalledWith({ level: 0.5 })

    rig.setMasterMuted(true)
    expect(calls.setMasterMuted).toHaveBeenCalledWith({ muted: true })

    rig.setTunerMuted(true)
    expect(calls.setTunerMuted).toHaveBeenCalledWith({ muted: true })
  })
})

describe('preset scenes (issue #712)', () => {
  function fakeShell() {
    const calls: Record<string, unknown>[] = []
    const ok = (extra = {}) => Promise.resolve({ ok: true, ...extra })
    const bridge = new Proxy({} as OpenAxeBridge, {
      get:
        (_target, method: string) =>
        (args: Record<string, unknown> = {}) => {
          calls.push({ call: method, ...args })
          return ok(method === 'scenes' ? { current: 0, levels: Array(8).fill(1) } : {})
        },
    })
    return { bridge, calls }
  }

  it('writes a silent scene in one message, and none of what scenes share', async () => {
    const { bridge, calls } = fakeShell()
    const rig = new NativeGraphRig(bridge)
    await rig.enableScenes()
    calls.length = 0
    rig.scenes!.writeBlock(3, 'd', 'delay', {
      params: { model: 'tape', feedback: 0.25, input_level: 0.5 },
      bypass: true,
    })
    rig.scenes!.writeBlock(3, 'r', 'return', { params: { relayMuted: 1, relayLink: 2 } })
    expect(calls.map((c) => [c.call, c.op, c.scene])).toEqual([
      ['scenes', 'write', 3],
      ['scenes', 'write', 3],
    ])
    expect(calls[0]!.writes).toEqual([
      { method: 'setBlockTrim', blockId: 'd', input: 0.5 },
      { method: 'setDelayModel', blockId: 'd', model: 'tape' },
      { method: 'setParam', blockId: 'd', key: 'feedback', value: 0.25 },
      { method: 'setBypass', blockId: 'd', bypassed: true },
    ])
    expect(calls[1]!.writes).toEqual([
      { method: 'setRelayMuted', blockId: 'r', muted: true },
      { method: 'setBypass', blockId: 'r', bypassed: false },
    ])
  })

  it('stays without scenes when the shell is too old', async () => {
    const old = new NativeGraphRig({
      scenes: () => Promise.reject(new Error('missing')),
    } as unknown as OpenAxeBridge)
    await old.enableScenes()
    expect(old.scenes).toBeNull()
  })

  it("adopts a DAW project's scenes, and does not write them back", async () => {
    const { bridge, calls } = fakeShell()
    const scene = (feedback: number) => ({ bypass: false, params: { feedback } })
    const state = {
      schemaVersion: 2,
      activeScene: 4,
      scenes: Array.from({ length: 8 }, (_, i) => (i === 4 ? { name: 'Solo', color: 'blue' } : {})),
      blocks: [
        {
          id: '0',
          kind: 'delay',
          row: 0,
          col: 0,
          params: {},
          scenes: Array.from({ length: 8 }, (_, i) => scene(i / 10)),
        },
      ],
      edges: [],
    }
    const rig = new NativeGraphRig(
      new Proxy(bridge, {
        get: (target, method: string) =>
          method === 'getState'
            ? () => Promise.resolve({ ok: true, state })
            : Reflect.get(target, method),
      }),
    )
    const adopted = (await rig.adoptFromCore())!
    expect(adopted.blocks[0]!.params.feedback).toBe(0.4)
    expect(adopted.scenes!.activeScene).toBe(4)
    expect(adopted.scenes!.scenes[4]).toMatchObject({ name: 'Solo', color: 'blue' })
    await rig.enableScenes(adopted.scenes!.scenes)
    calls.length = 0
    adopted.scenes!.scenes.forEach((s, i) =>
      rig.scenes!.writeBlock(i, '0', 'delay', s.blocks['0']!),
    )
    expect(calls).toEqual([])
  })

  it("adopts a DAW project's channels with what each has loaded (#730)", async () => {
    const { bridge, calls } = fakeShell()
    const channel = (inputTrim: number, id: string) => ({
      inputTrim,
      outputTrim: 1,
      params: {},
      model: { name: `Name of ${id}`, path: id, hash: id },
    })
    const state = {
      schemaVersion: 3,
      activeScene: 1,
      scenes: Array.from({ length: 8 }, () => ({})),
      blocks: [
        {
          id: '0',
          kind: 'amp',
          row: 0,
          col: 0,
          channels: [channel(0.5, 'one'), channel(0.25, 'two'), null, null],
          scenes: Array.from({ length: 8 }, (_, i) => ({
            channel: i === 1 ? 'B' : 'A',
            bypass: false,
          })),
        },
      ],
      edges: [],
    }
    const rig = new NativeGraphRig(
      new Proxy(bridge, {
        get: (target, method: string) =>
          method === 'getState'
            ? () => Promise.resolve({ ok: true, state, changedScenes: [4, 5] })
            : method === 'scenes'
              ? (args: { op: string }) => {
                  calls.push({ call: 'scenes', ...args })
                  return Promise.resolve({ ok: true, current: 1, levels: [], channels: true })
                }
              : Reflect.get(target, method),
      }),
    )
    const adopted = (await rig.adoptFromCore())!
    expect(adopted.hasChannels).toBe(true)
    expect(adopted.changedScenes).toEqual([4, 5])
    const block = adopted.blocks[0]!
    expect(block).toMatchObject({ channel: 1, params: { input_level: 0.25 } })
    expect(block.channels!.map((c) => c?.params.input_level)).toEqual([
      0.5,
      0.25,
      undefined,
      undefined,
    ])
    expect(adopted.scenes!.scenes.map((s) => s.blocks['0']!.channel)).toEqual([
      0, 1, 0, 0, 0, 0, 0, 0,
    ])
    const live = rig.getBlock('0') as unknown as NativeBlock
    expect(live.getLoadedModel()).toEqual({ id: 'two', name: 'Name of two' })
    expect(live.assets.get(0)?.id).toBe('one')

    await rig.enableScenes(adopted.scenes!.scenes, true, adopted.blocks)
    calls.length = 0
    adopted.scenes!.scenes.forEach((s, i) => rig.scenes!.writeBlock(i, '0', 'amp', s.blocks['0']!))
    block.channels!.forEach((c, i) => c && rig.scenes!.writeChannel('0', 'amp', i, c.params))
    expect(calls).toEqual([])
    rig.scenes!.selectChannel('0', 0)
    rig.scenes!.writeChannel('0', 'amp', 0, { ...block.channels![0]!.params, input_level: 0.75 })
    expect(calls).toMatchObject([
      { op: 'selectChannel', blockId: '0', channel: 0 },
      { op: 'writeChannel', blockId: '0', channel: 0 },
    ])
  })
})
