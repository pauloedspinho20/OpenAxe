// @vitest-environment node
//
// Channels A to D (issue #730) through the store, presets, the rig, the real worklet
// and the committed WASM.
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

const cached = vi.hoisted(() => new Map<string, string>())
vi.mock('./assetCache', () => ({
  hasCachedAsset: (id: string) => Promise.resolve(cached.has(id)),
  getCachedAsset: (id: string) =>
    Promise.resolve(cached.has(id) ? new Blob([cached.get(id)!]) : undefined),
}))

import { applyMidiParamValue } from '../midi/params'
import { useBlockPresetStore } from '../blockPresets/blockPresetStore'
import { applyPreset } from '../presets/apply'
import { clearChannel, pasteChannel, readChannel, swapChannels } from '../presets/channelActions'
import { capturePreset } from '../presets/capture'
import { presetFromJson } from '../presets/presetIO'
import type { Preset, PresetBlockChannel } from '../presets/types'
import { hasUnsavedChanges } from '../presets/unsavedChanges'
import { SceneNavigator } from '../scenes/sceneNavigator'
import { useGraphStore } from '../state/graphStore'
import { usePresetBankStore } from '../state/presetBankStore'
import {
  flushHistoryForTests,
  resetHistoryForTests,
  setHistoryTarget,
  useHistoryStore,
} from '../state/historyStore'
import { bindGraphRig } from './bindGraphRig'
import { GraphRig } from './GraphRig'
import { clearPreloadedModels } from './modelPreloader'
import type { RigBlock } from './RigBlock'
import { RigWorkletNode } from './RigWorkletNode'
import { openWorkletScenes } from './SceneWriter'

const here = (path: string) => fileURLToPath(new URL(path, import.meta.url))
const WORKLET_URL = new URL('../../public/wasm-core/openAxeRigWorklet.js', import.meta.url)
const MODELS = '../../../../packages/core/third_party/nam-core/example_models/'
const model = (name: string) => readFileSync(here(`${MODELS}${name}.nam`), 'utf8')

let Processor: any = null
const scope = globalThis as unknown as Record<string, unknown>
scope.currentFrame = 0
scope.AudioWorkletProcessor = class {
  port = { onmessage: null, postMessage: () => {} }
}
scope.registerProcessor = (_name: string, klass: any) => {
  Processor = klass
}
scope.sampleRate = 48000
const memory = WebAssembly.Memory.prototype as unknown as { toResizableBuffer?: unknown }
if (typeof memory.toResizableBuffer !== 'function') {
  memory.toResizableBuffer = function (this: WebAssembly.Memory) {
    return this.buffer
  }
}

const context = {
  sampleRate: 48000,
  decodeAudioData: () => {
    const samples = new Float32Array(64).fill(0.5)
    return Promise.resolve({ numberOfChannels: 1, length: 64, getChannelData: () => samples })
  },
} as unknown as AudioContext
const store = useGraphStore
let wasmModule: WebAssembly.Module
let proc: any
let rig: GraphRig
let unbind: () => void

const settle = async () => {
  for (let i = 0; i < 12; i++) await new Promise((r) => setTimeout(r, 1))
}

function play(buffers = 60): void {
  const stereo = () => [new Float32Array(128), new Float32Array(128)]
  const hardware = Array.from({ length: 16 }, () => new Float32Array(128))
  for (let i = 0; i < buffers; i++) proc.process([stereo(), []], [stereo(), hardware])
}

/** The engine's own document, the block looked up by the app's id. */
function engineBlock(id: string): any {
  play()
  const { module, graph } = proc
  const size = module._openaxe_serialize_state(graph, 0, 0)
  const ptr = module._malloc(size)
  module._openaxe_serialize_state(graph, ptr, size)
  const state = JSON.parse(module.UTF8ToString(ptr))
  module._free(ptr)
  return state.blocks.find((b: any) => Number(b.id) === proc.blockByJs.get(id))
}

const channel = (gain: number, modelId: string | null): PresetBlockChannel => ({
  params: { input_level: gain },
  modelId,
  modelName: modelId && `Name of ${modelId}`,
})

function preset(channels: (PresetBlockChannel | null)[], letters: number[] = []): Preset {
  return {
    id: 'p',
    name: 'P',
    tags: [],
    favorite: false,
    createdAt: 0,
    updatedAt: 0,
    blocks: [
      { id: 'a', kind: 'amp', row: 0, col: 0, params: {}, channel: letters[0] ?? 0, channels },
    ],
    edges: [],
    masterLevel: 1,
    masterMuted: false,
    hasChannels: true,
    activeScene: 0,
    scenes: Array.from({ length: 8 }, (_, i) => ({
      name: '',
      color: null,
      level: 1,
      blocks: { a: { params: {}, bypass: false, channel: letters[i] ?? 0 } },
    })),
  }
}

const four = () =>
  preset(
    [channel(0.1, 'one'), channel(0.2, 'two'), channel(0.3, 'one'), channel(0.4, null)],
    [1, 0, 2, 3],
  )
const live = (id: string) => rig.getBlock(id) as unknown as RigBlock
const amp = () => live('a')
const states = () => [0, 1, 2, 3].map((i) => amp().assets.get(i)?.state ?? null)

async function open(p: Preset) {
  const result = await applyPreset(context, p, rig, store)
  await settle()
  return result
}

beforeAll(async () => {
  wasmModule = await WebAssembly.compile(
    readFileSync(here('../../public/wasm-core/openaxe_core.wasm')),
  )
  await import(WORKLET_URL.href)
})

beforeEach(async () => {
  clearPreloadedModels()
  cached.clear()
  cached.set('one', model('wavenet'))
  cached.set('two', model('lstm'))
  proc = new Processor({ processorOptions: { wasmModule, reverbKind: 8 } })
  const port: any = {
    onmessage: null,
    postMessage: (m: unknown) => void proc.handleMessage(structuredClone(m)),
  }
  proc.port.postMessage = (data: unknown) => port.onmessage?.({ data })
  await proc.ready
  const worklet = new (RigWorkletNode as any)({
    port,
    context: { state: 'suspended' },
  }) as RigWorkletNode
  rig = new (GraphRig as any)(context, worklet) as GraphRig
  rig.scenes = await openWorkletScenes(worklet, false, false)
  store.getState().loadGraph([], [], 1, false)
  setHistoryTarget({ rig, context })
  resetHistoryForTests()
  unbind = bindGraphRig(store, rig)
  await settle()
})

afterEach(() => {
  unbind()
  setHistoryTarget(null)
  vi.restoreAllMocks()
})

describe('channels, from a preset to the engine', () => {
  it('opens a preset with four channels, each with its own model and knobs', async () => {
    expect((await open(four())).missingAssets).toEqual([])
    const block = engineBlock('a')
    expect(block.channels.map((c: any) => Number(c.inputTrim.toFixed(3)))).toEqual([
      0.1, 0.2, 0.3, 0.4,
    ])
    expect(block.channels.map((c: any) => !!c.model)).toEqual([true, true, true, false])
    expect(block.channels[0].model.hash).toBe(block.channels[2].model.hash)
    expect(block.channels[0].model.hash).not.toBe(block.channels[1].model.hash)
    expect(block.scenes.map((s: any) => s.channel).join('')).toBe('BACDAAAA')
    expect(store.getState().blocks[0]).toMatchObject({ channel: 1, params: { input_level: 0.2 } })
    expect(amp().getLoadedModel()?.id).toBe('two')
    expect(states()).toEqual(['loaded', 'loaded', 'loaded', null])
  })

  it('switches with the scene and by hand, and edits only the channel shown', async () => {
    await open(four())
    store.getState().setBlockParams('a', { input_level: 0.9 })
    // Straight on, before the knob move had time to be sent.
    store.getState().selectScene(1)
    await settle()
    expect(amp().getLoadedModel()?.id).toBe('one')
    expect(amp().getParams().input_level).toBe(0.1)
    store.getState().selectChannel('a', 1)
    expect(store.getState().blocks[0]!.params.input_level).toBe(0.9)
    store.getState().setBlockParams('a', { input_level: 0.7 })
    await settle()
    const block = engineBlock('a')
    expect(block.channels.map((c: any) => Number(c.inputTrim.toFixed(3)))).toEqual([
      0.1, 0.7, 0.3, 0.4,
    ])
    expect(block.scenes.map((s: any) => s.channel).join('')).toBe('BBCDAAAA')
  })

  it('starts a channel never used as a copy, and loads into it alone', async () => {
    await open(preset([channel(0.5, 'one'), null, null, null]))
    store.getState().selectChannel('a', 3)
    await settle()
    expect(amp().getLoadedModel()?.id).toBe('one')
    await amp().loadModel(model('lstm'), undefined, { id: 'two', name: 'Two' })
    store.getState().setBlockParams('a', { input_level: 0.25 })
    await settle()
    const { channels } = engineBlock('a')
    expect(channels[1]).toBeNull()
    expect(channels[3].inputTrim).toBeCloseTo(0.25)
    expect(channels[0].inputTrim).toBeCloseTo(0.5)
    expect(channels[3].model.hash).not.toBe(channels[0].model.hash)
  })

  it('saves what it opened, through a file, and knows when something changed', async () => {
    await open(four())
    const saved = structuredClone(capturePreset('p', 'P', rig, store))
    expect(saved.blocks[0]!.channels!.map((c) => c?.modelId)).toEqual(['one', 'two', 'one', null])
    const read = presetFromJson(JSON.stringify(saved))
    expect(read).toMatchObject({ hasChannels: true, blocks: saved.blocks, scenes: saved.scenes })
    expect(hasUnsavedChanges(rig, saved, false, 1)).toBe(false)
    store.getState().selectScene(2)
    await settle()
    expect(hasUnsavedChanges(rig, saved, false, 1)).toBe(false)
    // Another channel in this scene, then an edit in a channel no scene shows now.
    store.getState().selectChannel('a', 0)
    await settle()
    expect(hasUnsavedChanges(rig, saved, false, 2)).toBe(true)
    store.getState().selectChannel('a', 2)
    await settle()
    expect(hasUnsavedChanges(rig, saved, false, 3)).toBe(false)
    await amp().unloadModel(0)
    expect(hasUnsavedChanges(rig, saved, false, 4)).toBe(true)
  })

  it('undoes a switch and an edit', async () => {
    await open(four())
    resetHistoryForTests()
    store.getState().setBlockParams('a', { input_level: 0.6 })
    flushHistoryForTests()
    store.getState().selectChannel('a', 2)
    flushHistoryForTests()
    await settle()
    await useHistoryStore.getState().undo()
    await settle()
    expect(store.getState().blocks[0]).toMatchObject({ channel: 1, params: { input_level: 0.6 } })
    await useHistoryStore.getState().undo()
    await settle()
    expect(store.getState().blocks[0]!.params.input_level).toBe(0.2)
    expect(engineBlock('a').channels[1].inputTrim).toBeCloseTo(0.2)
    expect(amp().assets.get(0)?.id).toBe('one')
  })

  it('plays as soon as its scene is loaded, then loads the channel chosen meanwhile first', async () => {
    const order: string[] = []
    const load = RigWorkletNode.prototype.loadModel
    vi.spyOn(RigWorkletNode.prototype, 'loadModel').mockImplementation(async function (
      this: RigWorkletNode,
      ...args
    ) {
      order.push('ABCD'[args[3]!]!)
      if (order.length === 1) store.getState().selectChannel('a', 3)
      await settle()
      return load.apply(this, args)
    })
    cached.set('three', model('wavenet_a1_standard'))
    await applyPreset(
      context,
      preset([channel(1, 'one'), channel(1, 'two'), channel(1, 'three'), channel(1, 'three')]),
      rig,
      store,
    )
    // Playable now, though only A is in.
    expect(states()).toEqual(['loaded', 'waiting', 'waiting', 'waiting'])
    await vi.waitFor(() => expect(states()).toEqual(['loaded', 'loaded', 'loaded', 'loaded']), 5000)
    expect(order).toEqual(['B', 'D', 'C'])
  })

  it('keeps a model that is not on this device through a save', async () => {
    const wanted = preset([channel(1, 'gone'), channel(1, 'two'), channel(1, 'lost'), null])
    const { missingAssets } = await open(wanted)
    expect(missingAssets.map((m) => [m.id, m.channel])).toEqual([
      ['gone', undefined],
      ['lost', 2],
    ])
    expect(amp().getLoadedModel()).toBeNull()
    const saved = capturePreset('p', 'P', rig, store)
    expect(saved.blocks[0]!.channels!.map((c) => c?.modelId)).toEqual([
      'gone',
      'two',
      'lost',
      undefined,
    ])
    expect(saved.blocks[0]!.modelName).toBe('Name of gone')
    // The channel must be empty, not a copy of the one it started from.
    expect(engineBlock('a').channels.map((c: any) => !!c?.model)).toEqual([
      false,
      true,
      false,
      false,
    ])
  })

  it('keeps the reference of a file that turns out to be unusable', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    cached.set('bad', '{}')
    vi.spyOn(RigWorkletNode.prototype, 'loadIr').mockRejectedValue(new Error('refused'))
    const wanted = preset([channel(1, 'two'), channel(1, 'bad'), null, null])
    const ir = { params: {}, irId: 'one', irName: 'IR' }
    wanted.blocks.push({
      id: 'c',
      kind: 'cab',
      row: 0,
      col: 1,
      params: {},
      channel: 0,
      channels: [{ params: {} }, ir, null, null],
    })
    await open(wanted)
    await vi.waitFor(() => expect(live('c').assets.get(1)?.state).toBe('missing'))
    expect(amp().assets.get(1)).toEqual({ id: 'bad', name: 'Name of bad', state: 'missing' })
    expect(live('c').assets.get(1)?.id).toBe('one')
    // Not left waiting: the channel can be chosen, and is silent of a model.
    store.getState().selectChannel('a', 1)
    await settle()
    expect(engineBlock('a').channels[1].model).toBeUndefined()
  })

  it('gives a new block in such a rig channels, and none in any other', async () => {
    await open(four())
    const id = store.getState().addBlock('cab', 0, 1)
    await settle()
    expect(engineBlock(id).channels[0]).not.toBeNull()
    store.getState().selectChannel(id, 1)
    const audio = await context.decodeAudioData(new ArrayBuffer(0))
    expect(await live(id).loadIR(audio, undefined, { id: 'ir', name: 'IR' })).toBe(true)
    await settle()
    expect(engineBlock(id).channels.map((c: any) => !!c?.ir)).toEqual([false, true, false, false])

    const { hasChannels: _hasChannels, scenes: _scenes, ...plain } = preset([])
    await open({
      ...plain,
      blocks: [
        { id: 'a', kind: 'amp', row: 0, col: 0, params: {}, modelId: 'one', modelName: 'One' },
      ],
    })
    expect(engineBlock('a').channels).toBeUndefined()
    expect(store.getState().hasChannels).toBe(false)
    expect(capturePreset('p', 'P', rig, store)).not.toHaveProperty('hasChannels')
  })

  it('sends a bypass and a knob of another block made along with a switch', async () => {
    await open(four())
    const other = store.getState().addBlock('amp', 0, 1)
    await settle()
    store.getState().setBlockBypass('a', true)
    store.getState().setBlockParams(other, { input_level: 0.35 })
    store.getState().selectChannel('a', 2)
    await settle()
    expect(engineBlock('a').scenes[0]).toMatchObject({ channel: 'C', bypass: true })
    expect(engineBlock(other).channels[0].inputTrim).toBeCloseTo(0.35)
  })

  it('gives each preset the kind of rig it asks for, however many came before', async () => {
    const { hasChannels: _hasChannels, scenes, ...rest } = preset([])
    const block = { id: 'a', kind: 'amp' as const, row: 0, col: 0, params: {} }
    const plain: Preset = {
      ...rest,
      blocks: [block],
      scenes: scenes!.map((s) => ({ ...s, blocks: { a: { params: {}, bypass: false } } })),
    }
    // The engine uses old rigs again, with whatever they were left with.
    for (let i = 0; i < 4; i++) {
      await open({ ...four(), activeScene: 5 })
      expect(rig.scenes!.channels).toBe(true)
      expect(engineBlock('a').channels).toHaveLength(4)
      play(2000)
      await open(plain)
      expect(rig.scenes!.channels).toBe(false)
      expect(engineBlock('a').channels).toBeUndefined()
      expect(proc.module._openaxe_current_scene(proc.graph)).toBe(0)
      play(2000)
    }
  })

  const gains = () => engineBlock('a').channels.map((c: any) => c && Number(c.inputTrim.toFixed(3)))
  const letters = () =>
    engineBlock('a')
      .scenes.map((s: any) => s.channel)
      .join('')
  const ids = () => [0, 1, 2, 3].map((i) => amp().assets.get(i)?.id ?? null)

  it('pastes a channel into another, model and knobs, playing or not', async () => {
    await open(four()) // on B
    const a = readChannel(rig, 'a', 0)!
    await pasteChannel({ rig, context }, 'a', 3, a)
    await settle()
    expect(gains()).toEqual([0.1, 0.2, 0.3, 0.1])
    expect(ids()).toEqual(['one', 'two', 'one', 'one'])
    // What was copied is what is pasted, though A has changed since.
    await pasteChannel({ rig, context }, 'a', 0, readChannel(rig, 'a', 1)!)
    await pasteChannel({ rig, context }, 'a', 1, a)
    await settle()
    expect(gains()).toEqual([0.2, 0.1, 0.3, 0.1])
    expect(ids()).toEqual(['two', 'one', 'one', 'one'])
    expect(store.getState().blocks[0]!.params.input_level).toBe(0.1)
    expect(amp().getLoadedModel()?.id).toBe('one')
    const { channels } = engineBlock('a')
    expect(channels[1].model.hash).toBe(channels[3].model.hash)
    expect(channels[0].model.hash).not.toBe(channels[1].model.hash)
    expect(letters()).toBe('BACDAAAA')
  })

  it('swaps two channels, also one without a model, and undoes it in one step', async () => {
    await open(four())
    resetHistoryForTests()
    await swapChannels({ rig, context }, 'a', 3, 1)
    await settle()
    flushHistoryForTests()
    expect(gains()).toEqual([0.1, 0.4, 0.3, 0.2])
    expect(ids()).toEqual(['one', null, 'one', 'two'])
    expect(engineBlock('a').channels.map((c: any) => !!c.model)).toEqual([true, false, true, true])
    await useHistoryStore.getState().undo()
    await settle()
    await vi.waitFor(() => expect(states()).toEqual(['loaded', 'loaded', 'loaded', null]))
    expect(gains()).toEqual([0.1, 0.2, 0.3, 0.4])
    expect(ids()).toEqual(['one', 'two', 'one', null])
  })

  it('clears a channel no scene is on, which then starts as a copy again', async () => {
    await open(four())
    clearChannel('a', 3) // scene 4 is on it
    await settle()
    expect(gains()).toEqual([0.1, 0.2, 0.3, 0.4])
    store.getState().copyBlockToScenes('a', [3, 2], false)
    clearChannel('a', 3)
    clearChannel('a', 2)
    await settle()
    expect(letters()).toBe('BABBAAAA')
    expect(gains()).toEqual([0.1, 0.2, null, null])
    const saved = capturePreset('p', 'P', rig, store)
    expect(saved.blocks[0]!.channels!.map(Boolean)).toEqual([true, true, false, false])
    store.getState().selectChannel('a', 2)
    await settle()
    expect(gains()).toEqual([0.1, 0.2, 0.2, null])
    expect(ids()[2]).toBe('two')
    const { channels } = engineBlock('a')
    expect(channels[2].model.hash).toBe(channels[1].model.hash)
  })

  it('swaps in a rig with channels when the grid is emptied after an old preset', async () => {
    const { hasChannels: _hasChannels, scenes: _scenes, ...plain } = preset([])
    await open({ ...plain, blocks: [{ id: 'a', kind: 'amp', row: 0, col: 0, params: {} }] })
    expect(rig.scenes!.channels).toBe(false)
    usePresetBankStore.setState({ slots: [null, null], hydrated: true, active: 0 })
    SceneNavigator.setTarget({ rig, context })
    await SceneNavigator.goToPreset(1)
    await settle()
    expect(rig.scenes!.channels).toBe(true)
    expect(store.getState()).toMatchObject({ hasChannels: true, blocks: [] })
    const id = store.getState().addBlock('amp', 0, 0)
    await settle()
    store.getState().selectChannel(id, 1)
    await settle()
    expect(engineBlock(id).channels.map(Boolean)).toEqual([true, true, false, false])
    // Emptied again, there is nothing to swap.
    const stage = vi.spyOn(rig, 'beginStage')
    await SceneNavigator.goToPreset(0)
    await settle()
    expect(stage).not.toHaveBeenCalled()
    expect(store.getState()).toMatchObject({ hasChannels: true, blocks: [] })
    SceneNavigator.setTarget(null)
  })

  it('moves the knobs of the current channel from MIDI, the camera and a block preset', async () => {
    await open(four())
    // The camera uses the same call as MIDI, with a finer value.
    expect(applyMidiParamValue('a', 'input_level', 127)).toBe(true)
    const full = store.getState().blocks[0]!.params.input_level as number
    await settle()
    expect(full).toBeGreaterThan(1)
    expect(gains()).toEqual([0.1, Number(full.toFixed(3)), 0.3, 0.4])
    store.getState().selectScene(2)
    useBlockPresetStore.getState().applyPreset('a', {
      id: 'x',
      name: 'X',
      kind: 'amp',
      params: { input_level: 0.55 },
    } as never)
    await settle()
    expect(gains()).toEqual([0.1, Number(full.toFixed(3)), 0.55, 0.4])
    expect(amp().getLoadedModel()?.id).toBe('one')
  })

  it('stays in step through random edits', async () => {
    await open(four())
    let seed = 4242
    const pick = (n: number) => {
      seed = (seed * 1103515245 + 12345) % 2147483648
      return Math.floor((seed / 2147483648) * n)
    }
    const g = () => store.getState()
    for (let step = 0; step < 160; step++) {
      const action = pick(8)
      if (action < 2) g().selectScene(pick(8))
      else if (action < 4) g().selectChannel('a', pick(4))
      else if (action < 6) g().setBlockParams('a', { input_level: pick(100) / 100 })
      else if (action === 6) g().setBlockBypass('a', pick(2) === 1)
      else g().copyBlockToScenes('a', [pick(8), pick(8)], false)
      if (pick(3) === 0) await settle()
      if (step % 10 !== 9) continue
      await settle()
      const saved = capturePreset('p', 'P', rig, store)
      const mine = saved.blocks[0]!
      const engine = engineBlock('a')
      mine.channels!.forEach((c, i) => {
        expect(engine.channels[i].inputTrim, `step ${step}`).toBeCloseTo(
          Number(c!.params.input_level),
          4,
        )
      })
      saved.scenes!.forEach((s, i) => {
        expect(engine.scenes[i].channel, `step ${step} scene ${i}`).toBe(
          'ABCD'[s.blocks.a!.channel!],
        )
        expect(engine.scenes[i].bypass ?? false).toBe(s.blocks.a!.bypass ?? false)
      })
    }
  }, 30_000)
})
