// @vitest-environment node
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { beforeAll, describe, expect, it } from 'vitest'

import {
  computeEsrAndDcLoss,
  forwardAndBackwardCpu,
  forwardWaveNetCpu,
  initWaveNetWeights,
  trainWaveNetCpu,
  type TrainProgress,
} from './cpuTrainer'
import { atEngineOutput } from './engineOutput'
import {
  deserializeNamWeights,
  serializeContainerToNamJson,
  serializeWaveNetToNamJson,
  type NamCaptureMetadata,
} from './namSerializer'
import {
  A2_FULL,
  A2_LITE,
  ARCHITECTURES,
  computeParameterCount,
  computeReceptiveField,
  computeWaveNetWeightLayout,
  needsV07Schema,
  type WaveNetConfig,
} from './wavenetConfig'

/** A small network with every A2 feature: LeakyReLU, mixed kernels, a multi-tap head. */
const TINY_A2: WaveNetConfig = {
  layers: [
    {
      input_size: 1,
      condition_size: 1,
      head_size: 1,
      channels: 3,
      kernel_size: 2,
      kernel_sizes: [2, 4, 3],
      dilations: [1, 2, 3],
      activation: 'LeakyReLU',
      gated: false,
      head_bias: true,
      head_kernel_size: 4,
    },
  ],
  head: null,
  head_scale: 0.05,
}

const META: NamCaptureMetadata = {
  name: 'A2 Test',
  modeledBy: 'OpenAxe Test',
  gearType: 'amp',
  gearMake: 'Test',
  gearModel: 'A2',
  toneType: 'hi_gain',
  loudnessDb: -18,
  validationEsr: 0,
}

/** Non-zero biases so every weight is exercised. */
function testWeights(config: WaveNetConfig, seed: number): Float32Array {
  const w = initWaveNetWeights(config, seed)
  const layout = computeWaveNetWeightLayout(config)
  for (let i = 0; i < w.length; i++) {
    if (i !== layout.headScaleOffset && w[i] === 0) w[i] = ((i % 7) - 3) * 0.04
  }
  return w
}

const WASM_PATH = fileURLToPath(
  new URL('../../../public/wasm-core/openaxe_core.wasm', import.meta.url),
)
const WASM_JS_URL = new URL('../../../public/wasm-core/openaxe_core.js', import.meta.url)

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

// eslint-disable-next-line @typescript-eslint/no-explicit-any
let mod: Record<string, any>

beforeAll(async () => {
  const wasmModule = await WebAssembly.compile(readFileSync(WASM_PATH))
  const glue = (await import(WASM_JS_URL.href)) as {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    default: (opts: Record<string, unknown>) => Promise<Record<string, any>>
  }
  mod = await glue.default({
    instantiateWasm(imports: WebAssembly.Imports, success: (inst: WebAssembly.Instance) => void) {
      void WebAssembly.instantiate(wasmModule, imports).then((inst) => success(inst))
      return {}
    },
  })
})

/** Runs `signal` through NeuralAmpModelerCore (an amp block loaded with `namJson`). */
function runCore(namJson: string, signal: Float32Array): Float32Array {
  const frames = signal.length
  const graph = mod._openaxe_graph_create()
  // OPENAXE_BLOCK_AMP = 9, IN_RAIL = -1, OUT_RAIL = -2
  const ampId = mod._openaxe_add_block(graph, 9, 0, 0)
  mod._openaxe_connect(graph, -1, 0, ampId, 0)
  mod._openaxe_connect(graph, ampId, 0, -2, 0)
  const bytes = new TextEncoder().encode(namJson + '\0')
  const ptr = mod._malloc(bytes.length)
  mod.HEAPU8.set(bytes, ptr)
  const status = mod._openaxe_load_nam_model_json(graph, ampId, ptr)
  mod._free(ptr)
  expect(status).toBe(0)
  mod._openaxe_reset(graph, 48000, frames)

  const bufs = [0, 1, 2, 3].map(() => mod._malloc(frames * 4) as number)
  const inPtrs = mod._malloc(8)
  const outPtrs = mod._malloc(8)
  mod.HEAPU32.set([bufs[0], bufs[1]], inPtrs >> 2)
  mod.HEAPU32.set([bufs[2], bufs[3]], outPtrs >> 2)
  mod.HEAPF32.set(signal, bufs[0]! >> 2)
  mod.HEAPF32.set(signal, bufs[1]! >> 2)
  mod._openaxe_process(graph, inPtrs, 2, outPtrs, 2, frames)
  const out = new Float32Array(mod.HEAPF32.buffer, bufs[2], frames).slice()
  for (const b of [...bufs, inPtrs, outPtrs]) mod._free(b)
  mod._openaxe_graph_destroy(graph)
  return out
}

/** Our CPU forward, prewarmed with `rf` zeros the way NAM Core's Reset() is, as the engine puts it out. */
function runCpu(config: WaveNetConfig, weights: Float32Array, signal: Float32Array): Float32Array {
  const rf = computeReceptiveField(config)
  const padded = new Float32Array(rf + signal.length)
  padded.set(signal, rf)
  return atEngineOutput(forwardWaveNetCpu(config, weights, padded).slice(rf))
}

function testSignal(n: number): Float32Array {
  const s = new Float32Array(n)
  for (let t = 0; t < n; t++) s[t] = 0.5 * Math.sin(t * 0.13) + 0.25 * Math.cos(t * 0.37)
  return s
}

function mae(a: Float32Array, b: Float32Array): number {
  let e = 0
  for (let i = 0; i < a.length; i++) e += Math.abs(a[i]! - b[i]!)
  return e / a.length
}

describe('A2 architecture', () => {
  it('matches the weight counts and receptive field of NAM A2 exports', () => {
    // Counts of Tone3000's A2 export (A2-Lite 1871, A2-Full 12146 weights).
    expect(computeParameterCount(A2_LITE.config)).toBe(1871)
    expect(computeParameterCount(A2_FULL.config)).toBe(12146)
    // 1 + sum((k - 1) * d) + (16 - 1)
    expect(computeReceptiveField(A2_FULL.config)).toBe(6347)
    expect(needsV07Schema(A2_FULL.config)).toBe(true)
    expect(ARCHITECTURES.a2.submodels.map((s) => s.label)).toEqual(['A2-Lite', 'A2-Full'])
  })

  it('matches finite-difference gradients (LeakyReLU, mixed kernels, multi-tap head)', () => {
    const weights = testWeights(TINY_A2, 321)
    const layout = computeWaveNetWeightLayout(TINY_A2)
    const T = 96
    const input = new Float32Array(T)
    const target = new Float32Array(T)
    for (let t = 0; t < T; t++) {
      input[t] = 0.6 * Math.sin(t * 0.19) + 0.25 * Math.cos(t * 0.43)
      target[t] = 0.5 * Math.tanh(2.2 * input[t]!)
    }
    const startIdx = computeReceptiveField(TINY_A2) - 1
    const dcWeight = 0.05
    const { grads } = forwardAndBackwardCpu(TINY_A2, weights, input, target, startIdx, dcWeight)

    const eps = 1e-4
    let checked = 0
    for (let i = 0; i < weights.length; i++) {
      if (i === layout.headScaleOffset) continue
      const orig = weights[i]!
      weights[i] = orig + eps
      const lPlus = computeEsrAndDcLoss(
        target,
        forwardWaveNetCpu(TINY_A2, weights, input),
        startIdx,
        dcWeight,
      ).totalLoss
      weights[i] = orig - eps
      const lMinus = computeEsrAndDcLoss(
        target,
        forwardWaveNetCpu(TINY_A2, weights, input),
        startIdx,
        dcWeight,
      ).totalLoss
      weights[i] = orig
      const numGrad = (lPlus - lMinus) / (2 * eps)
      const anaGrad = grads[i]!
      const absErr = Math.abs(numGrad - anaGrad)
      const relErr = absErr / Math.max(1e-4, Math.abs(numGrad) + Math.abs(anaGrad))
      expect(absErr < 5e-4 || relErr < 2e-2).toBe(true)
      checked++
    }
    expect(checked).toBe(weights.length - 1)
  })

  it('writes a v0.7 .nam that NAM Core plays exactly like our forward pass', () => {
    const weights = testWeights(TINY_A2, 99)
    const json = serializeWaveNetToNamJson(TINY_A2, weights, 48000, META)
    const doc = JSON.parse(json) as { version: string; config: { layers: unknown[] } }
    expect(doc.version).toBe('0.7.0')
    const signal = testSignal(256)
    expect(mae(runCpu(TINY_A2, weights, signal), runCore(json, signal))).toBeLessThan(1e-5)

    const back = deserializeNamWeights(json)
    expect(back.config).toEqual(TINY_A2)
    expect(Array.from(back.flatWeights)).toEqual(Array.from(weights))
  })

  it('plays the real A2-Lite and A2-Full shapes like NAM Core', () => {
    for (const sm of [A2_LITE, A2_FULL]) {
      const weights = testWeights(sm.config, 7)
      const json = serializeWaveNetToNamJson(sm.config, weights, 48000, META)
      const signal = testSignal(512)
      expect(mae(runCpu(sm.config, weights, signal), runCore(json, signal))).toBeLessThan(1e-5)
    }
  })

  it('exports both sizes as a SlimmableContainer that NAM Core loads, Full by default', () => {
    const lite = testWeights(A2_LITE.config, 11)
    const full = testWeights(A2_FULL.config, 12)
    const json = serializeContainerToNamJson(
      [
        { config: A2_FULL.config, weights: full, maxValue: A2_FULL.maxValue },
        {
          config: A2_LITE.config,
          weights: lite,
          maxValue: A2_LITE.maxValue,
          loudness: { loudness: -20, gain: 0.5 },
        },
      ],
      48000,
      META,
    )
    const doc = JSON.parse(json) as {
      architecture: string
      version: string
      weights: unknown[]
      config: { submodels: { max_value: number; model: { metadata: Record<string, unknown> } }[] }
    }
    expect(doc.architecture).toBe('SlimmableContainer')
    expect(doc.version).toBe('0.7.0')
    expect(doc.weights).toEqual([])
    // Sorted by max_value, the last covering 1.0.
    expect(doc.config.submodels.map((s) => s.max_value)).toEqual([0.5, 1])
    expect(doc.config.submodels[0]!.model.metadata.loudness).toBe(-20)

    const signal = testSignal(512)
    expect(mae(runCpu(A2_FULL.config, full, signal), runCore(json, signal))).toBeLessThan(1e-5)

    // The in-app reader scores the largest submodel.
    const back = deserializeNamWeights(json)
    expect(back.config).toEqual(A2_FULL.config)
  })

  it('trains companion networks alongside the primary, each with its own best epoch', async () => {
    const companion: WaveNetConfig = {
      ...TINY_A2,
      layers: [{ ...TINY_A2.layers[0]!, channels: 2 }],
    }
    const n = 12000
    const input = new Float32Array(n)
    const target = new Float32Array(n)
    for (let t = 0; t < n; t++) {
      input[t] = 0.5 * Math.sin(t * 0.031) * (0.6 + 0.4 * Math.sin(t * 0.0007))
      target[t] = 0.4 * Math.tanh(3 * input[t]!) + 0.1 * (t > 0 ? input[t - 1]! : 0)
    }
    const progress: TrainProgress[] = []
    const result = await trainWaveNetCpu({
      config: TINY_A2,
      companions: [companion],
      input,
      target,
      epochs: 6,
      chunkSize: 1024,
      onProgress: (p) => progress.push(p),
    })
    expect(progress).toHaveLength(6)
    expect(progress[0]!.companions).toHaveLength(1)
    expect(result.companions).toHaveLength(1)
    const comp = result.companions![0]!
    expect(comp.weights.length).toBe(computeParameterCount(companion))
    expect(result.weights.length).toBe(computeParameterCount(TINY_A2))
    // Both learned: the best validation ESR beats the first epoch's.
    expect(result.bestValEsr).toBeLessThan(progress[0]!.valEsr)
    expect(comp.bestValEsr).toBeLessThan(progress[0]!.companions![0]!.valEsr)
    expect(comp.bestValEsr).toBe(Math.min(...progress.map((p) => p.companions![0]!.valEsr)))
  })

  it('runs a real A2 Lite + Full epoch on the CPU with finite losses', async () => {
    const n = 26000
    const input = testSignal(n)
    const target = input.map((x) => 0.6 * Math.tanh(4 * x))
    const result = await trainWaveNetCpu({
      config: A2_FULL.config,
      companions: [A2_LITE.config],
      input,
      target,
      epochs: 1,
      chunkSize: 2048,
    })
    expect(Number.isFinite(result.bestValEsr)).toBe(true)
    expect(Number.isFinite(result.companions![0]!.bestValEsr)).toBe(true)
  }, 60000)
})
