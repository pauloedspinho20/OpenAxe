// @vitest-environment node
import { describe, expect, it } from 'vitest'

import { generateReferenceSweepFallback } from '../captureWasm'
import { splitTrainVal } from './dataSplit'
import { buildNamCliModelConfig, buildNamCliTrainArgs } from './namCliConfig'
import { WAVENET_PRESETS, computeReceptiveField } from './wavenetConfig'

type Layer = Record<string, unknown>
const layersOf = (cfg: Record<string, unknown>) =>
  ((cfg.net as Record<string, unknown>).config as Record<string, unknown>).layers_configs as Layer[]

describe('buildNamCliModelConfig', () => {
  const preset = WAVENET_PRESETS.lite.config

  it('uses the current NAM layer schema: a head object, no legacy keys', () => {
    const cfg = buildNamCliModelConfig(preset, 0.004, 'current')
    const layers = layersOf(cfg)
    expect(layers).toHaveLength(preset.layers.length)
    layers.forEach((l, i) => {
      const src = preset.layers[i]!
      expect(l.head).toEqual({ out_channels: src.head_size, kernel_size: 1, bias: src.head_bias })
      expect(l.channels).toBe(src.channels)
      expect(l.dilations).toEqual(src.dilations)
      expect(l).not.toHaveProperty('head_size')
      expect(l).not.toHaveProperty('head_bias')
      expect(l).not.toHaveProperty('gated')
    })
  })

  it('keeps the legacy keyword-argument schema for older trainers', () => {
    const layers = layersOf(buildNamCliModelConfig(preset, 0.004, 'legacy'))
    layers.forEach((l, i) => {
      expect(l.head_size).toBe(preset.layers[i]!.head_size)
      expect(l.head_bias).toBe(preset.layers[i]!.head_bias)
      expect(l.gated).toBe(false)
      expect(l).not.toHaveProperty('head')
    })
  })

  it('nests scheduler arguments under kwargs and passes the learning rate', () => {
    const cfg = buildNamCliModelConfig(preset, 0.002, 'current')
    expect(cfg.optimizer).toEqual({ lr: 0.002 })
    expect(cfg.lr_scheduler).toEqual({ class: 'ExponentialLR', kwargs: { gamma: 0.993 } })
    expect((cfg.net as Record<string, Record<string, unknown>>).config!.head_scale).toBe(
      preset.head_scale,
    )
  })
})

describe('buildNamCliTrainArgs', () => {
  it('passes the in-app held-out split as NAM sample ranges', () => {
    const config = WAVENET_PRESETS.standard.config
    const ref = generateReferenceSweepFallback(48000, 18)
    const split = splitTrainVal(ref, ref, computeReceptiveField(config))
    const args = buildNamCliTrainArgs(config, split, 100, 0.004)
    const warmup = computeReceptiveField(config) - 1
    expect(args.trainStop).toBe(split.trainIn.length)
    // NAM scores validation from start + receptive_field - 1: the held-out audio.
    expect(args.valStart + warmup).toBe(args.trainStop)
    expect(args.valStop - args.valStart).toBe(split.valIn.length)
    expect(args.trainNy).toBe(8192)
    expect(args.batchSize).toBe(16)
  })

  it('shrinks ny and the batch so a short capture still yields full batches', () => {
    const config = WAVENET_PRESETS.feather.config
    const ref = generateReferenceSweepFallback(48000, 3)
    const split = splitTrainVal(ref, ref, computeReceptiveField(config))
    const args = buildNamCliTrainArgs(config, split, 20, 0.004)
    const warmup = computeReceptiveField(config) - 1
    const items = Math.floor((args.trainStop - warmup) / args.trainNy)
    expect(args.trainNy).toBeLessThanOrEqual(args.trainStop - warmup)
    expect(args.batchSize).toBeGreaterThanOrEqual(1)
    expect(args.batchSize).toBeLessThanOrEqual(items)
  })
})
