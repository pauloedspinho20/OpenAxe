// @vitest-environment node
//
// Old presets and what they were moved to, played by the committed WASM (issue #713):
// the difference has to stay below -90 dBFS.
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { beforeAll, describe, expect, it } from 'vitest'
import { initWaveNetWeights } from '../../capture/trainer/cpuTrainer'
import { serializeWaveNetToNamJson } from '../../capture/trainer/namSerializer'
import { WAVENET_PRESETS } from '../../capture/trainer/wavenetConfig'
import type { BlockKind, EffectParams } from '../../engine/blocks/Block'
import { GraphRig } from '../../engine/GraphRig'
import { cacheModelText } from '../../engine/modelPreloader'
import { RigWorkletNode } from '../../engine/RigWorkletNode'
import { SceneWriter, WorkletScenes } from '../../engine/SceneWriter'
import { normalizeBank } from '../../scenes/sceneBankStore'
import { useGraphStore } from '../../state/graphStore'
import { applyPreset } from '../apply'
import { createEmptyPresetBank } from '../presetBankStore'
import type { Preset } from '../types'
import { createScenes } from '../scenes'
import { toChannels } from '../toChannels'
import { planMove } from './planMove'

const WASM = fileURLToPath(new URL('../../../public/wasm-core/openaxe_core.wasm', import.meta.url))
const WORKLET = new URL('../../../public/wasm-core/openAxeRigWorklet.js', import.meta.url)
/** A small amp model with fixed weights: CI's unit job has no submodules, so no example model. */
function ampModel(): string {
  // Untrained weights play very quietly: bring the output up to an amp's level.
  const config = { ...WAVENET_PRESETS.nano.config, head_scale: 0.4 }
  return serializeWaveNetToNamJson(config, initWaveNetWeights(config, 3), 48000, {
    name: 'Wavenet',
    modeledBy: 'test',
    gearType: 'amp',
    gearMake: 'test',
    gearModel: 'test',
    toneType: 'clean',
    loudnessDb: -18,
    validationEsr: 0,
  })
}

let Processor: any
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

let wasmModule: WebAssembly.Module
beforeAll(async () => {
  wasmModule = await WebAssembly.compile(readFileSync(WASM))
  await import(WORKLET.href)
  cacheModelText('wavenet', ampModel())
})

const QUIET = 300
const LOUD = 700

/** Load a preset into a new engine and play a plucked note through it, at its master level. */
async function render(preset: Preset, scenes: boolean, channels = false): Promise<Float32Array> {
  const proc = new Processor({ processorOptions: { wasmModule, reverbKind: 8 } })
  const port: any = {
    onmessage: null,
    postMessage: (m: unknown) => void proc.handleMessage(structuredClone(m)),
  }
  proc.port.postMessage = (data: unknown) => port.onmessage?.({ data })
  await proc.ready
  const context = { sampleRate: 48000 } as unknown as AudioContext
  const worklet = new (RigWorkletNode as any)({ port }) as RigWorkletNode
  const rig = new (GraphRig as any)(context, worklet) as GraphRig
  if (scenes) {
    expect(await worklet.enableScenes(false)).toBe(true)
    if (channels) expect(await worklet.enableChannels(false)).toBe(true)
    rig.scenes = new SceneWriter(new WorkletScenes(worklet, false), { channels })
  }
  const { missingAssets } = await applyPreset(context, preset, rig, useGraphStore)
  expect(missingAssets).toEqual([])
  for (let i = 0; i < 6; i++) await new Promise((r) => setTimeout(r, 1))

  const heard = new Float32Array(LOUD * 128 * 2)
  const hardware = Array.from({ length: 16 }, () => new Float32Array(128))
  for (let i = 0; i < QUIET + LOUD; i++) {
    const input = new Float32Array(128)
    // Silence first, so the change of rig is over before there is anything to hear.
    if (i >= QUIET) {
      for (let n = 0; n < 128; n++) {
        const t = ((i - QUIET) * 128 + n) / 48000
        input[n] = 0.5 * Math.exp(-2 * t) * Math.sin(2 * Math.PI * (110 + 60 * t) * t)
      }
    }
    const out = [new Float32Array(128), new Float32Array(128)]
    proc.process([[input, input], []], [out, hardware])
    if (i >= QUIET) out.forEach((ch, c) => heard.set(ch, ((i - QUIET) * 2 + c) * 128))
  }
  return heard.map((v) => v * preset.masterLevel)
}

const peak = (a: Float32Array) => a.reduce((m, v) => Math.max(m, Math.abs(v)), 0)

type Row = [kind: BlockKind, params: EffectParams, bypass?: boolean]
const ids = ['x', 'y', 'z']
function preset(name: string, masterLevel: number, rows: Row[], prefix = name): Preset {
  const path = ['IN', ...rows.map((_, i) => prefix + ids[i]), 'OUT']
  return {
    id: name,
    name,
    tags: [],
    favorite: false,
    createdAt: 1,
    updatedAt: 1,
    blocks: rows.map(([kind, params, bypass], col) => ({
      id: prefix + ids[col],
      kind,
      row: 0,
      col,
      params,
      ...(bypass !== undefined && { bypass }),
      ...(kind === 'amp' && { modelId: 'wavenet', modelName: 'Wavenet' }),
    })),
    edges: path.slice(1).map((to, i) => ({
      id: `${prefix}e${i}`,
      from: { blockId: path[i]!, port: 0 },
      to: { blockId: to, port: 0 },
    })),
    masterLevel,
    masterMuted: false,
  }
}

describe('moved presets', () => {
  it('sound as they did', async () => {
    // Four sounds of one rig that leave different settings out, at different levels, and
    // two of another with every type a scene can change.
    const presets = [
      preset('clean', 0.5, [
        ['compressor', {}],
        ['amp', { bass: 3 }],
        ['delay', { mix: 0.3 }],
      ]),
      preset('crunch', 1, [
        ['compressor', { threshold: -30, ratio: 8 }, true],
        ['amp', { input_level: 1.5, treble: -4 }],
        ['delay', { model: 'tape', mix: 0.5, time: 120 }],
      ]),
      preset('lead', 0.8, [
        ['compressor', { threshold: -24, character: 'fet' }],
        ['amp', { output_level: 0.7 }],
        ['delay', { model: 'analog', mix: 0.4, time: 90, feedback: 0.6 }, false],
      ]),
      preset('dry', 0.9, [
        ['compressor', {}, true],
        ['amp', {}, true],
        ['delay', {}, true],
      ]),
      preset('hall', 1, [
        ['chorus', { mix: 0.5 }],
        ['reverb', { roomSize: 0.8 }],
      ]),
      preset('plate', 0.7, [
        ['chorus', {}, true],
        ['reverb', { reverbAlgorithm: 'plate', roomSize: 0.5 }],
      ]),
    ]
    const bank = createEmptyPresetBank()
    presets.forEach((p, i) => (bank.slots[i] = p.id))
    const scenes = normalizeBank({})!
    scenes.scenes[0]!.slots = [0, 4, 1, 2, 5, 3, null, null]
    const plan = planMove({ presets, bank, scenes, mappings: [] })
    expect(plan.presets).toHaveLength(2)

    const renders: Float32Array[] = []
    for (const [slot, place] of scenes.scenes[0]!.slots.entries()) {
      if (place === null) continue
      const before = presets[place]!
      const to = plan.slotMap[0]![slot]!
      const after = { ...plan.presets.find((p) => p.id === to.presetId)!, activeScene: to.scene }
      const was = await render(before, false)
      const is = await render(after, true, true)
      const difference = peak(was.map((v, i) => v - is[i]!))
      expect(peak(was), before.name).toBeGreaterThan(0.01)
      expect(20 * Math.log10(difference + 1e-12), before.name).toBeLessThan(-90)
      renders.push(was)
    }
    // Guard against comparing nothing: the sounds do differ from one another.
    expect(peak(renders[0]!.map((v, i) => v - renders[2]![i]!))).toBeGreaterThan(0.01)
  }, 60_000)
})

describe('presets with eight scenes given channels', () => {
  /** A repeatable generator, so a failure can be looked at again. */
  function random(seed: number) {
    let s = seed
    return (n: number) => {
      s = (Math.imul(s, 1103515245) + 12345) >>> 0
      return Math.floor((s / 2 ** 32) * n)
    }
  }

  // Up to eight settings of two blocks that take channels, some bypassed. The second has
  // room for another copy only by moving the blocks, and the last needs a second preset.
  it.each([
    [1, 0],
    [2, 0],
    [3, 7],
  ])(
    'sound as they did, seed %i with %i blocks more',
    async (seed, more) => {
      const pick = random(seed)
      const rows: Row[] = [
        ['amp', {}],
        ...Array.from({ length: more }, (): Row => ['chorus', {}, true]),
        ['amp', {}],
        ['delay', { mix: 0.3 }],
      ]
      const old = preset(`seed${seed}`, 0.8, [['amp', {}]])
      old.blocks = rows.map(([kind, params, bypass = false], col) => ({
        id: `b${col}`,
        kind,
        row: 0,
        col,
        params,
        bypass,
        ...(kind === 'amp' && { modelId: 'wavenet', modelName: 'Wavenet' }),
      }))
      const path = ['IN', ...old.blocks.map((b) => b.id), 'OUT']
      old.edges = path.slice(1).map((to, i) => ({
        id: `e${i}`,
        from: { blockId: path[i]!, port: 0 },
        to: { blockId: to, port: 0 },
      }))
      const scenes = createScenes(old.blocks)
      for (const scene of scenes) {
        for (const block of old.blocks.filter((b) => b.kind === 'amp')) {
          scene.blocks[block.id] = {
            params: {
              bass: pick(21) - 10,
              treble: pick(21) - 10,
              input_level: 0.5 + pick(6) / 10,
              output_level: 0.5 + pick(6) / 10,
            },
            bypass: pick(4) === 0,
          }
        }
      }
      const { presets, presetOf, added } = toChannels({ ...old, scenes })
      expect(presets.length).toBe(more ? 2 : 1)
      expect(added.length > 0).toBe(more === 0)

      for (let scene = 0; scene < 8; scene++) {
        const was = await render({ ...old, scenes, activeScene: scene }, true)
        const is = await render({ ...presets[presetOf[scene]!]!, activeScene: scene }, true, true)
        const difference = peak(was.map((v, i) => v - is[i]!))
        expect(peak(was), `scene ${scene}`).toBeGreaterThan(0.001)
        expect(20 * Math.log10(difference + 1e-12), `scene ${scene}`).toBeLessThan(-90)
      }
    },
    120_000,
  )
})
