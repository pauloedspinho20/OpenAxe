// @vitest-environment node
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

import {
  computeEsrAndDcLoss,
  forwardAndBackwardCpu,
  forwardWaveNetCpu,
  initWaveNetWeights,
  trainWaveNetCpu,
} from './cpuTrainer'
import { atEngineOutput } from './engineOutput'
import { deserializeNamWeights, serializeWaveNetToNamJson } from './namSerializer'
import {
  WAVENET_PRESETS,
  computeParameterCount,
  computeReceptiveField,
  computeWaveNetWeightLayout,
  type WaveNetConfig,
} from './wavenetConfig'

const TINY_TEST_CONFIG: WaveNetConfig = {
  layers: [
    {
      input_size: 1,
      condition_size: 1,
      head_size: 2,
      channels: 3,
      kernel_size: 3,
      dilations: [1, 2],
      activation: 'Tanh',
      gated: false,
      head_bias: false,
    },
    {
      input_size: 3,
      condition_size: 1,
      head_size: 1,
      channels: 2,
      kernel_size: 3,
      dilations: [1, 4],
      activation: 'Tanh',
      gated: false,
      head_bias: true,
    },
  ],
  head: null,
  head_scale: 0.05,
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

describe('WaveNet config & .nam serializer', () => {
  it('computes expected receptive fields and parameter counts for all presets', () => {
    expect(computeReceptiveField(WAVENET_PRESETS.standard.config)).toBe(4093)
    // Weight counts of NAM's own presets (neural-amp-modeler WaveNet exports).
    expect(computeParameterCount(WAVENET_PRESETS.nano.config)).toBe(842)
    expect(computeParameterCount(WAVENET_PRESETS.feather.config)).toBe(3026)
    expect(computeParameterCount(WAVENET_PRESETS.lite.config)).toBe(6554)
    expect(computeParameterCount(WAVENET_PRESETS.standard.config)).toBe(13802)
    for (const p of Object.values(WAVENET_PRESETS)) {
      expect(computeReceptiveField(p.config)).toBe(4093)
    }
  })

  it('round-trips .nam v0.5.4 JSON cleanly', () => {
    const weights = initWaveNetWeights(TINY_TEST_CONFIG, 9)
    const json = serializeWaveNetToNamJson(TINY_TEST_CONFIG, weights, 48000, {
      name: 'Test Amp',
      modeledBy: 'OpenAxe',
      gearType: 'amp',
      gearMake: 'Fender',
      gearModel: 'Deluxe',
      toneType: 'crunch',
      loudnessDb: -16.5,
      inputLevelDbu: 12.2,
      outputLevelDbu: 10.1,
      validationEsr: 0.008,
    })

    const parsed = JSON.parse(json) as Record<string, unknown>
    expect(parsed.version).toBe('0.5.4')
    expect(parsed.architecture).toBe('WaveNet')
    expect(parsed.sample_rate).toBe(48000)

    const back = deserializeNamWeights(json)
    expect(back.sampleRate).toBe(48000)
    expect(back.flatWeights.length).toBe(weights.length)
    for (let i = 0; i < weights.length; i++) {
      expect(back.flatWeights[i]).toBeCloseTo(weights[i]!, 6)
    }
  })

  it('matches finite-difference gradients across every trainable weight and bias', () => {
    const weights = initWaveNetWeights(TINY_TEST_CONFIG, 123)
    const layout = computeWaveNetWeightLayout(TINY_TEST_CONFIG)
    // Perturb biases to non-zero so bias gradients & interactions are also exercised.
    for (let i = 0; i < weights.length; i++) {
      if (i !== layout.headScaleOffset && weights[i] === 0) {
        weights[i] = ((i % 5) - 2) * 0.07
      }
    }

    const T = 96
    const input = new Float32Array(T)
    const target = new Float32Array(T)
    for (let t = 0; t < T; t++) {
      input[t] = 0.6 * Math.sin(t * 0.19) + 0.25 * Math.cos(t * 0.43)
      target[t] = 0.5 * Math.tanh(2.2 * input[t]!)
    }

    const startIdx = 16
    const dcWeight = 0.05
    const { grads } = forwardAndBackwardCpu(
      TINY_TEST_CONFIG,
      weights,
      input,
      target,
      startIdx,
      dcWeight,
    )

    const eps = 1e-3
    for (let i = 0; i < weights.length; i++) {
      if (i === layout.headScaleOffset) continue
      const orig = weights[i]!

      weights[i] = orig + eps
      const pPlus = forwardWaveNetCpu(TINY_TEST_CONFIG, weights, input)
      const lPlus = computeEsrAndDcLoss(target, pPlus, startIdx, dcWeight).totalLoss

      weights[i] = orig - eps
      const pMinus = forwardWaveNetCpu(TINY_TEST_CONFIG, weights, input)
      const lMinus = computeEsrAndDcLoss(target, pMinus, startIdx, dcWeight).totalLoss

      weights[i] = orig

      const numGrad = (lPlus - lMinus) / (2 * eps)
      const anaGrad = grads[i]!
      const absErr = Math.abs(numGrad - anaGrad)
      const relErr = absErr / Math.max(1e-4, Math.abs(numGrad) + Math.abs(anaGrad))
      expect(absErr < 5e-4 || relErr < 2e-2).toBe(true)
    }
  })

  it('converges to < 0.01 validation ESR on a synthetic nonlinear tube-style target', async () => {
    const trainConfig: WaveNetConfig = {
      layers: [
        {
          input_size: 1,
          condition_size: 1,
          head_size: 4,
          channels: 4,
          kernel_size: 3,
          dilations: [1, 2, 4, 8],
          activation: 'Tanh',
          gated: false,
          head_bias: false,
        },
        {
          input_size: 4,
          condition_size: 1,
          head_size: 1,
          channels: 4,
          kernel_size: 3,
          dilations: [1, 2, 4, 8],
          activation: 'Tanh',
          gated: false,
          head_bias: true,
        },
      ],
      head: null,
      head_scale: 0.02,
    }

    const N = 16000
    const input = new Float32Array(N)
    const target = new Float32Array(N)
    let lp = 0
    for (let t = 0; t < N; t++) {
      const x =
        0.55 * Math.sin(2 * Math.PI * 140 * (t / 48000)) +
        0.3 * Math.sin(2 * Math.PI * 330 * (t / 48000)) +
        0.15 * Math.sin(2 * Math.PI * 880 * (t / 48000))
      input[t] = x
      lp = 0.7 * lp + 0.3 * x
      target[t] = 0.65 * Math.tanh(2.5 * lp) + 0.08 * lp * lp
    }

    const result = await trainWaveNetCpu({
      config: trainConfig,
      input,
      target,
      epochs: 35,
      learningRate: 0.015,
      chunkSize: 2048,
    })

    expect(result.bestValEsr).toBeLessThan(0.01)
    expect(result.validationTarget.length).toBeGreaterThan(500)
    expect(result.validationPred.length).toBe(result.validationTarget.length)
  }, 30_000)

  it('matches compiled NeuralAmpModelerCore WASM inference within < 1e-5 MAE', async () => {
    const wasmModule = await WebAssembly.compile(readFileSync(WASM_PATH))
    const glue = (await import(WASM_JS_URL.href)) as {
      default: (opts: Record<string, unknown>) => Promise<Record<string, any>>
    }
    const mod = await glue.default({
      instantiateWasm(imports: WebAssembly.Imports, success: (inst: WebAssembly.Instance) => void) {
        WebAssembly.instantiate(wasmModule, imports).then((inst) => success(inst))
        return {}
      },
    })

    const weights = initWaveNetWeights(TINY_TEST_CONFIG, 777)
    const layout = computeWaveNetWeightLayout(TINY_TEST_CONFIG)
    for (let i = 0; i < weights.length; i++) {
      if (i !== layout.headScaleOffset && weights[i] === 0) {
        weights[i] = ((i % 7) - 3) * 0.04
      }
    }

    const namJson = serializeWaveNetToNamJson(TINY_TEST_CONFIG, weights, 48000, {
      name: 'WASM Parity Check',
      modeledBy: 'OpenAxe Test',
      gearType: 'amp',
      gearMake: 'Test',
      gearModel: 'WaveNet',
      toneType: 'clean',
      loudnessDb: -18,
      validationEsr: 0.0,
    })

    const graph = mod._openaxe_graph_create()
    // OPENAXE_BLOCK_AMP = 9, IN_RAIL = -1, OUT_RAIL = -2
    const ampId = mod._openaxe_add_block(graph, 9, 0, 0)
    expect(ampId).toBeGreaterThanOrEqual(0)
    expect(mod._openaxe_connect(graph, -1, 0, ampId, 0)).toBeGreaterThanOrEqual(0)
    expect(mod._openaxe_connect(graph, ampId, 0, -2, 0)).toBeGreaterThanOrEqual(0)

    const encoder = new TextEncoder()
    const jsonBytes = encoder.encode(namJson + '\0')
    const jsonPtr = mod._malloc(jsonBytes.length)
    mod.HEAPU8.set(jsonBytes, jsonPtr)
    const loadStatus = mod._openaxe_load_nam_model_json(graph, ampId, jsonPtr)
    mod._free(jsonPtr)
    expect(loadStatus).toBe(0)

    const frames = 256
    mod._openaxe_reset(graph, 48000, frames)

    const signal = new Float32Array(frames)
    for (let t = 0; t < frames; t++) {
      signal[t] = 0.5 * Math.sin(t * 0.13) + 0.25 * Math.cos(t * 0.37)
    }

    const inLPtr = mod._malloc(frames * 4)
    const inRPtr = mod._malloc(frames * 4)
    const outLPtr = mod._malloc(frames * 4)
    const outRPtr = mod._malloc(frames * 4)
    const inPtrs = mod._malloc(8)
    const outPtrs = mod._malloc(8)
    mod.HEAPU32.set([inLPtr, inRPtr], inPtrs >> 2)
    mod.HEAPU32.set([outLPtr, outRPtr], outPtrs >> 2)
    mod.HEAPF32.set(signal, inLPtr >> 2)
    mod.HEAPF32.set(signal, inRPtr >> 2)

    mod._openaxe_process(graph, inPtrs, 2, outPtrs, 2, frames)
    const wasmOut = new Float32Array(mod.HEAPF32.buffer, outLPtr, frames).slice()

    mod._free(inPtrs)
    mod._free(outPtrs)
    mod._free(inLPtr)
    mod._free(inRPtr)
    mod._free(outLPtr)
    mod._free(outRPtr)
    mod._openaxe_graph_destroy(graph)

    // NAMCore's Reset() prewarms `rf` zeros through the WaveNet before processing `signal`.
    const rf = computeReceptiveField(TINY_TEST_CONFIG)
    const padded = new Float32Array(rf + frames)
    padded.set(signal, rf)
    const cpuFull = forwardWaveNetCpu(TINY_TEST_CONFIG, weights, padded)
    const cpuTail = atEngineOutput(cpuFull.subarray(rf))

    let mae = 0
    for (let t = 0; t < frames; t++) {
      mae += Math.abs(cpuTail[t]! - wasmOut[t]!)
    }
    mae /= frames
    expect(mae).toBeLessThan(1e-5)
  })
})
