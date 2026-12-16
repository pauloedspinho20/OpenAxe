// @vitest-environment node
import { describe, expect, it } from 'vitest'

import { deserializeNamWeights, normalizeWaveNetConfig } from './namSerializer'
import { WAVENET_PRESETS, computeParameterCount } from './wavenetConfig'

const off = { active: false, shift: true, groups: 1 }

/** A layer array exactly as `nam-full` 0.13 (.nam v0.7.0) exports it with NAM's defaults. */
function v07Layer(
  inputSize: number,
  channels: number,
  headSize: number,
  headBias: boolean,
  dilations: number[],
) {
  const n = dilations.length
  return {
    input_size: inputSize,
    condition_size: 1,
    head: { out_channels: headSize, kernel_size: 1, bias: headBias },
    channels,
    kernel_sizes: Array(n).fill(3),
    dilations,
    activation: Array(n).fill({ type: 'Tanh' }),
    bottleneck: channels,
    head1x1: { active: false, out_channels: 1, groups: 1 },
    layer1x1: { active: true, groups: 1 },
    groups_input: 1,
    groups_input_mixin: 1,
    conv_pre_film: off,
    conv_post_film: off,
    input_mixin_pre_film: off,
    input_mixin_post_film: off,
    activation_pre_film: off,
    activation_post_film: off,
    layer1x1_post_film: off,
    head1x1_post_film: off,
    gating_mode: Array(n).fill('none'),
    secondary_activation: Array(n).fill(null),
    slimmable: null,
  }
}

const v07Feather = () => ({
  layers: [
    v07Layer(1, 8, 4, false, [1, 2, 4, 8, 16, 32, 64]),
    v07Layer(8, 4, 1, true, [128, 256, 512, 1, 2, 4, 8, 16, 32, 64, 128, 256, 512]),
  ],
  head: null,
  head_scale: 0.02,
})

describe('normalizeWaveNetConfig', () => {
  it('maps a default v0.7 config onto the classic layout one-to-one', () => {
    const cfg = normalizeWaveNetConfig(v07Feather())
    expect(cfg).toEqual(WAVENET_PRESETS.feather.config)
    // NAM's own Feather has 3026 weights.
    expect(computeParameterCount(cfg)).toBe(3026)
  })

  it('passes classic configs through unchanged', () => {
    const classic = WAVENET_PRESETS.lite.config
    expect(normalizeWaveNetConfig(classic as unknown as Record<string, unknown>)).toEqual(classic)
  })

  it.each([
    ['gating', (l: Record<string, unknown>) => (l.gating_mode = Array(7).fill('gated'))],
    ['a bottleneck', (l: Record<string, unknown>) => (l.bottleneck = 2)],
    [
      'a head 1x1',
      (l: Record<string, unknown>) => (l.head1x1 = { active: true, out_channels: 1, groups: 1 }),
    ],
    [
      'FiLM conditioning',
      (l: Record<string, unknown>) => (l.conv_pre_film = { ...off, active: true }),
    ],
    [
      'activation ReLU',
      (l: Record<string, unknown>) => (l.activation = Array(7).fill({ type: 'ReLU' })),
    ],
    [
      'mixed activations',
      (l: Record<string, unknown>) =>
        (l.activation = [{ type: 'LeakyReLU', negative_slope: 0.01 }, ...Array(6).fill('Tanh')]),
    ],
    [
      'a LeakyReLU slope other than',
      (l: Record<string, unknown>) =>
        (l.activation = Array(7).fill({ type: 'LeakyReLU', negative_slope: 0.2 })),
    ],
  ])('rejects %s by name', (what, mutate) => {
    const cfg = v07Feather()
    mutate(cfg.layers[0] as unknown as Record<string, unknown>)
    expect(() => normalizeWaveNetConfig(cfg)).toThrow(what)
  })

  it('reads mixed kernel sizes, LeakyReLU and a multi-tap head (A2 features)', () => {
    const cfg = v07Feather()
    const l = cfg.layers[0] as unknown as Record<string, unknown>
    ;(l.kernel_sizes as number[])[3] = 5
    l.activation = Array(7).fill({ type: 'LeakyReLU', negative_slope: 0.01 })
    l.head = { out_channels: 4, kernel_size: 16, bias: false }
    const out = normalizeWaveNetConfig(cfg).layers[0]!
    expect(out.kernel_sizes?.[3]).toBe(5)
    expect(out.activation).toBe('LeakyReLU')
    expect(out.head_kernel_size).toBe(16)
  })

  it('deserializes a v0.7 document', () => {
    const doc = {
      version: '0.7.0',
      architecture: 'WaveNet',
      sample_rate: 48000,
      config: v07Feather(),
      weights: Array(3026).fill(0.01),
    }
    const parsed = deserializeNamWeights(JSON.stringify(doc))
    expect(parsed.config.layers[0]!.head_size).toBe(4)
    expect(parsed.flatWeights).toHaveLength(3026)
  })
})
