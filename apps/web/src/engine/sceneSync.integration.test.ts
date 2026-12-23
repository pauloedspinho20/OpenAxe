// @vitest-environment node
//
// The store, the rig, the real worklet and the committed WASM together (issue #712):
// after any sequence of edits, each of the engine's eight scenes must hold what the
// app shows for it.
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { applyPreset } from '../presets/apply'
import { capturePreset } from '../presets/capture'
import { completeScene, currentScenes, startsOnInEveryScene } from '../presets/scenes'
import { hasUnsavedChanges } from '../presets/unsavedChanges'
import { useGraphStore } from '../state/graphStore'
import {
  flushHistoryForTests,
  resetHistoryForTests,
  setHistoryTarget,
  useHistoryStore,
} from '../state/historyStore'
import { COMPILED_BLOCK_KINDS } from '../effects/generatedBlockConfig'
import { getParamSchema } from '../effects/paramSchema'
import type { BlockKind } from './blocks/Block'
import { settingsFromCore } from '../native/nativeScenes'
import { bindGraphRig } from './bindGraphRig'
import { GraphRig } from './GraphRig'
import { RigWorkletNode } from './RigWorkletNode'
import { SceneWriter, WorkletScenes } from './SceneWriter'

const WORKLET_URL = new URL('../../public/wasm-core/openAxeRigWorklet.js', import.meta.url)
const WASM_PATH = fileURLToPath(
  new URL('../../public/wasm-core/openaxe_core.wasm', import.meta.url),
)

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

const context = { sampleRate: 48000 } as unknown as AudioContext
const store = useGraphStore
let wasmModule: WebAssembly.Module
let proc: any
let rig: GraphRig
let unbind: () => void

/** Let queued messages, awaited replies and the 0 ms parameter flush run. */
const settle = async () => {
  for (let i = 0; i < 6; i++) await new Promise((r) => setTimeout(r, 1))
}

/** Play a little: a preset change completes on the audio thread. */
function play(buffers = 300): void {
  const stereo = () => [new Float32Array(128), new Float32Array(128)]
  const hardware = Array.from({ length: 16 }, () => new Float32Array(128))
  for (let i = 0; i < buffers; i++) proc.process([stereo(), []], [stereo(), hardware])
}

function engineState(): any {
  play()
  const { module, graph } = proc
  const size = module._openaxe_serialize_state(graph, 0, 0)
  const ptr = module._malloc(size)
  module._openaxe_serialize_state(graph, ptr, size)
  const json = module.UTF8ToString(ptr)
  module._free(ptr)
  return JSON.parse(json)
}

function expectEngineMatchesStore(): void {
  const state = store.getState()
  const engine = engineState()
  expect(engine.activeScene).toBe(state.activeScene)
  const scenes = currentScenes({ ...state, scenes: state.scenes! })
  expect(engine.blocks).toHaveLength(state.blocks.length)
  scenes.forEach((scene, i) => {
    expect(engine.scenes[i].level).toBeCloseTo(scene.level, 5)
    const full = completeScene(scene, state.blocks)
    for (const block of state.blocks) {
      const core = engine.blocks.find((b: any) => Number(b.id) === proc.blockByJs.get(block.id))
      const mine = full.blocks[block.id]!
      const theirs = core.scenes[i]
      const where = `scene ${i + 1}, ${block.kind}`
      expect(theirs.bypass ?? false, `${where} bypass`).toBe(mine.bypass ?? false)
      expect(theirs.inputTrim ?? 1, `${where} input`).toBeCloseTo(
        Number(mine.params.input_level ?? 1),
        4,
      )
      if (block.kind === 'delay') {
        expect(theirs.delayModel ?? 'digital', where).toBe(mine.params.model ?? 'digital')
      }
      if (block.kind === 'reverb') {
        expect(theirs.reverbAlgorithm ?? 'hall', where).toBe(mine.params.reverbAlgorithm)
      }
      // Reading it back gives the app's own knob values (the plugin's editor does this).
      const read = settingsFromCore(block.kind, theirs)
      expect(read.bypass ?? false, `${where} read bypass`).toBe(mine.bypass ?? false)
      for (const [key, value] of Object.entries(read.params)) {
        const shown = mine.params[key]
        if (shown === undefined || typeof shown === 'boolean') continue
        if (typeof value === 'number' && typeof shown === 'number') {
          expect(value, `${where} read ${key}`).toBeCloseTo(shown, 3)
        } else {
          expect(value, `${where} read ${key}`).toBe(shown)
        }
      }
      for (const [key, value] of Object.entries(mine.params)) {
        if (typeof value !== 'number' || !(key in theirs.params)) continue
        if (key === 'input_level' || key === 'output_level') continue
        expect(theirs.params[key], `${where} ${key}`).toBeCloseTo(value, 3)
      }
    }
  })
}

beforeAll(async () => {
  wasmModule = await WebAssembly.compile(readFileSync(WASM_PATH))
  await import(WORKLET_URL.href)
})

beforeEach(async () => {
  proc = new Processor({ processorOptions: { wasmModule, reverbKind: 8 } })
  const port: any = {
    onmessage: null,
    postMessage: (m: unknown) => void proc.handleMessage(structuredClone(m)),
  }
  proc.port.postMessage = (data: unknown) => port.onmessage?.({ data })
  await proc.ready
  const worklet = new (RigWorkletNode as any)({ port }) as RigWorkletNode
  rig = new (GraphRig as any)(context, worklet) as GraphRig
  expect(await worklet.enableScenes(false)).toBe(true)
  rig.scenes = new SceneWriter(new WorkletScenes(worklet, false))
  store.getState().loadGraph([], [], 1, false)
  setHistoryTarget({ rig, context })
  resetHistoryForTests()
  unbind = bindGraphRig(store, rig)
  await settle()
})

afterEach(() => {
  unbind()
  setHistoryTarget(null)
})

describe('scenes, from the store to the engine', () => {
  it('keeps edits in the scene they were made in', async () => {
    const id = store.getState().addBlock('compressor', 0, 0)
    store.getState().setBlockParams(id, { threshold: -30 })
    // Straight on to another scene, before the edit had time to be sent.
    store.getState().selectScene(3)
    expect(store.getState().blocks[0]).toMatchObject({ bypass: true, params: {} })
    store.getState().setBlockBypass(id, false)
    store.getState().setBlockParams(id, { threshold: -12 })
    store.getState().selectScene(0)
    await settle()
    expect(store.getState().blocks[0]!.params.threshold).toBe(-30)
    expect((rig.getBlock(id) as any).getParams().threshold).toBe(-30)
    const block = engineState().blocks[0]
    expect(block.scenes[0].params.threshold).toBeCloseTo(-30)
    expect(block.scenes[3].params.threshold).toBeCloseTo(-12)
    expectEngineMatchesStore()
  })

  it('pastes over settings the copied scene never touched', async () => {
    const id = store.getState().addBlock('compressor', 0, 0)
    const untouched = currentScenes({ ...store.getState(), scenes: store.getState().scenes! })[0]!
    store.getState().selectScene(1)
    store.getState().setBlockParams(id, { threshold: -40 })
    await settle()
    store.getState().pasteScene(1, untouched)
    await settle()
    expect(engineState().blocks[0].scenes[1].params.threshold).toBeCloseTo(
      engineState().blocks[0].scenes[0].params.threshold,
    )
    expectEngineMatchesStore()
  })

  it('undoes an edit without flattening the scenes or leaving the scene', async () => {
    const id = store.getState().addBlock('compressor', 0, 0)
    store.getState().setBlockParams(id, { threshold: -30 })
    store.getState().selectScene(2)
    store.getState().setBlockParams(id, { threshold: -5 })
    flushHistoryForTests()
    store.getState().setBlockParams(id, { threshold: -8 })
    flushHistoryForTests()
    await settle()
    await useHistoryStore.getState().undo()
    await settle()
    expect(store.getState().activeScene).toBe(2)
    expect(store.getState().blocks[0]!.params.threshold).toBe(-5)
    expect(engineState().blocks[0].scenes[0].params.threshold).toBeCloseTo(-30)
    expectEngineMatchesStore()
  })

  it('saves and loads all eight scenes, and a scene change is not an unsaved edit', async () => {
    const id = store.getState().addBlock('delay', 0, 0)
    for (let i = 0; i < 8; i++) {
      store.getState().selectScene(i)
      store.getState().setBlockBypass(id, i % 2 === 1)
      store
        .getState()
        .setBlockParams(id, { model: ['digital', 'analog', 'tape'][i % 3]!, mix: i / 10 })
      store.getState().updateScene(i, { name: `S${i}`, level: 0.5 + i / 10 })
    }
    await settle()
    const saved = structuredClone(capturePreset('p', 'P', rig, store))
    expect(hasUnsavedChanges(rig, saved, false, 1)).toBe(false)
    store.getState().selectScene(2)
    await settle()
    expect(hasUnsavedChanges(rig, saved, false, 1)).toBe(false)
    store.getState().setBlockParams(id, { mix: 0.93 })
    await settle()
    expect(hasUnsavedChanges(rig, saved, false, 1)).toBe(true)

    await applyPreset(context, saved, rig, store)
    await settle()
    expect(store.getState().activeScene).toBe(7)
    expect(store.getState().scenes![5]!.name).toBe('S5')
    expect(hasUnsavedChanges(rig, saved, false, 1)).toBe(false)
    expectEngineMatchesStore()
  })

  it('opens a preset from before scenes as eight equal ones', async () => {
    await applyPreset(
      context,
      {
        id: 'old',
        name: 'Old',
        tags: [],
        favorite: false,
        createdAt: 0,
        updatedAt: 0,
        blocks: [
          {
            id: 'c',
            kind: 'compressor',
            row: 0,
            col: 0,
            bypass: false,
            params: { threshold: -33 },
          },
        ],
        edges: [],
        masterLevel: 1,
        masterMuted: false,
      },
      rig,
      store,
    )
    await settle()
    for (const scene of engineState().blocks[0].scenes) {
      expect(scene.params.threshold).toBeCloseTo(-33)
      expect(scene.bypass ?? false).toBe(false)
    }
    expectEngineMatchesStore()
  })

  it('keeps the loop in the Looper through undo and redo', async () => {
    const g = () => store.getState()
    const looper = g().addBlock('looper', 0, 0)
    const chorus = g().addBlock('chorus', 0, 1)
    await settle()
    const press = (action: 'record' | 'play') =>
      rig.looperPedal({ action, pressed: true, hasRelease: false })
    press('record')
    await settle()
    play(400)
    press('play')
    await settle()
    play(20)
    const loop = async () => {
      const status = rig.getLooperStatus()
      await settle()
      play(1)
      return status
    }
    const { length } = (await loop())!
    expect(length).toBeGreaterThan(1)

    const live = rig.getBlock(looper)
    g().setBlockParams(chorus, { mix: 0.9 })
    flushHistoryForTests()
    g().removeBlock(chorus)
    await settle()
    for (const step of ['undo', 'undo', 'redo', 'redo'] as const) {
      await useHistoryStore.getState()[step]()
      await settle()
      expect(rig.getBlock(looper)).toBe(live)
      expect(await loop()).toMatchObject({ state: 'playing', length })
      expectEngineMatchesStore()
    }
    await useHistoryStore.getState().undo()
    await useHistoryStore.getState().undo()
    await settle()
    // Back at the default, which the store says nothing about.
    const mix = engineState().blocks.find((b: any) => b.kind === 'chorus').scenes[0].params.mix
    expect(g().blocks.find((b) => b.id === chorus)!.params.mix).toBeUndefined()
    expect(mix).toBeCloseTo(
      Number(getParamSchema('chorus', {}).find((f) => f.key === 'mix')!.defaultValue),
    )
  })

  it.each([
    [false, 12345],
    [true, 12345],
    [true, 777],
    [true, 1],
    [true, 2],
    [true, 3],
    [true, 4],
    [false, 4],
  ])(
    'stays in step through random edits (undo with a Looper: %s, %i)',
    async (undo, start) => {
      let seed = start
      if (undo) store.getState().addBlock('looper', 3, 7)
      const looper = store.getState().blocks[0]?.id
      await settle()
      const live = looper && rig.getBlock(looper)
      const pick = (n: number) => {
        seed = (seed * 1103515245 + 12345) % 2147483648
        return Math.floor((seed / 2147483648) * n)
      }
      const g = () => store.getState()
      for (let step = 0; step < 250; step++) {
        if (undo && pick(5) === 0) {
          flushHistoryForTests()
          const { undo: back, redo: forth, canUndo } = useHistoryStore.getState()
          if (g().blocks.length > 1 || !canUndo) await (pick(3) === 0 ? forth() : back())
          await settle()
          if (g().blocks.some((b) => b.id === looper)) expect(rig.getBlock(looper!)).toBe(live)
          else return
        }
        const effects = g().blocks.filter((b) => b.kind !== 'looper')
        const block = effects[pick(Math.max(1, effects.length))]
        const action = pick(12)
        if (action === 0 && effects.length < 6) {
          const kind = (['compressor', 'delay', 'chorus', 'reverb'] as const)[pick(4)]!
          g().addBlock(kind, pick(4), effects.length)
        } else if (action === 1 && block && pick(3) === 0) g().removeBlock(block.id)
        else if (action === 2) g().swapScenes(pick(8), pick(8))
        else if (action === 3 && g().scenes) {
          g().pasteScene(pick(8), currentScenes({ ...g(), scenes: g().scenes! })[pick(8)]!)
        } else if (action === 4) g().updateScene(pick(8), { level: pick(20) / 10 })
        else if (action <= 7) g().selectScene(pick(8))
        else if (block && action === 8) g().setBlockBypass(block.id, pick(2) === 1)
        else if (block?.kind === 'compressor')
          g().setBlockParams(block.id, { threshold: -pick(50) })
        else if (block?.kind === 'chorus')
          g().setBlockParams(block.id, { input_level: pick(15) / 10 })
        else if (block?.kind === 'delay') {
          g().setBlockParams(block.id, {
            model: ['digital', 'analog', 'tape'][pick(3)]!,
            time: 50 + pick(400),
          })
        } else if (block) {
          g().setBlockParams(block.id, { reverbAlgorithm: ['hall', 'plate', 'spring'][pick(3)]! })
        }
        if (pick(3) === 0) await settle()
        if (step % 10 === 9) {
          await settle()
          expectEngineMatchesStore()
        }
      }
    },
    30_000,
  )

  it("copies a block's settings over ones the target scenes changed", async () => {
    const id = store.getState().addBlock('compressor', 0, 0)
    store.getState().selectScene(2)
    store.getState().setBlockParams(id, { threshold: -50, ratio: 12 })
    store.getState().selectScene(0)
    store.getState().setBlockParams(id, { threshold: -21 })
    await settle()
    store.getState().copyBlockToScenes(id, [2], false)
    store.getState().copyBlockToScenes(id, [5], true)
    await settle()
    const { scenes } = engineState().blocks[0]
    expect(scenes[2].params).toEqual(scenes[0].params)
    expect(scenes.map((s: any) => s.bypass)).toEqual([
      false,
      true,
      true,
      true,
      true,
      false,
      true,
      true,
    ])
    expect(scenes[4].params.threshold).not.toBeCloseTo(-21)
    expectEngineMatchesStore()
    store.getState().bypassBlockInOtherScenes(id)
    await settle()
    expect(
      engineState()
        .blocks[0].scenes.map((s: any) => s.bypass)
        .indexOf(false),
    ).toBe(0)
    expect(engineState().blocks[0].scenes[5].bypass).toBe(true)
    expectEngineMatchesStore()
  })

  it('reads every choice of every block back as the app names it', async () => {
    // Every effect in this build, and the synth.
    const kinds = ([...COMPILED_BLOCK_KINDS] as BlockKind[]).filter(
      (kind) => !startsOnInEveryScene(kind),
    )
    const { addBlock, setBlockParams, selectScene } = store.getState()
    const ids = kinds.map((kind, i) => addBlock(kind, i % 4, Math.floor(i / 4)))
    const choices = kinds.map((kind) =>
      getParamSchema(kind, {}).flatMap((f) =>
        f.control === 'select' && f.key !== 'tempoSync' ? [f] : [],
      ),
    )
    expect(choices.flat().length).toBeGreaterThan(20)
    for (let scene = 0; scene < 8; scene++) {
      selectScene(scene)
      kinds.forEach((_, i) => {
        const params = choices[i]!.map((f) => [f.key, f.options[scene % f.options.length]!.value])
        setBlockParams(ids[i]!, Object.fromEntries(params))
      })
    }
    // Blocks are added one after another.
    await vi.waitFor(() => expect(proc.blockByJs.size).toBe(kinds.length))
    await settle()
    const engine = engineState()
    const scenes = currentScenes({ ...store.getState(), scenes: store.getState().scenes! })
    kinds.forEach((kind, i) => {
      const block = engine.blocks.find((b: any) => Number(b.id) === proc.blockByJs.get(ids[i]!))
      scenes.forEach((scene, s) => {
        const read = settingsFromCore(kind, block.scenes[s]).params
        for (const { key } of choices[i]!) {
          expect(read[key], `scene ${s + 1}, ${kind} ${key}`).toBe(
            scene.blocks[ids[i]!]!.params[key],
          )
        }
      })
    })
  })
})
