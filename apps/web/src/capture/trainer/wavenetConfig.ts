export type WaveNetPresetId = 'nano' | 'feather' | 'lite' | 'standard'

export interface WaveNetLayerArrayConfig {
  input_size: number
  condition_size: number
  head_size: number
  channels: number
  kernel_size: number
  dilations: number[]
  activation: 'Tanh'
  gated: boolean
  head_bias: boolean
}

export interface WaveNetConfig {
  layers: WaveNetLayerArrayConfig[]
  head: null
  head_scale: number
}

export interface WaveNetPresetInfo {
  id: WaveNetPresetId
  label: string
  description: string
  config: WaveNetConfig
}

const STANDARD_DILATIONS = [1, 2, 4, 8, 16, 32, 64, 128, 256, 512]
/** NAM's "lite" split: the first array stops at 64, the second picks up at 128. */
const LITE_DILATIONS_1 = [1, 2, 4, 8, 16, 32, 64]
const LITE_DILATIONS_2 = [128, 256, 512, 1, 2, 4, 8, 16, 32, 64, 128, 256, 512]

/**
 * The two-array WaveNet of NAM's trainer presets (neural-amp-modeler
 * v0.10-v0.12 `get_wavenet_config`): array 1 has `c0` channels and a head of
 * `c1`, array 2 has `c1` channels and a 1-wide biased head. The models in
 * circulation (Tone3000 included) mostly use these, so "Lite" here is the
 * same network, receptive field and CPU cost as NAM's Lite.
 */
function makeTwoArrayConfig(
  c0: number,
  c1: number,
  dilations1: number[],
  dilations2: number[],
): WaveNetConfig {
  return {
    layers: [
      {
        input_size: 1,
        condition_size: 1,
        head_size: c1,
        channels: c0,
        kernel_size: 3,
        dilations: [...dilations1],
        activation: 'Tanh',
        gated: false,
        head_bias: false,
      },
      {
        input_size: c0,
        condition_size: 1,
        head_size: 1,
        channels: c1,
        kernel_size: 3,
        dilations: [...dilations2],
        activation: 'Tanh',
        gated: false,
        head_bias: true,
      },
    ],
    head: null,
    head_scale: 0.02,
  }
}

export const WAVENET_PRESETS: Record<WaveNetPresetId, WaveNetPresetInfo> = {
  nano: {
    id: 'nano',
    label: 'Nano',
    description: 'Ultra-lightweight (4/2 ch) — fast training & low CPU',
    config: makeTwoArrayConfig(4, 2, LITE_DILATIONS_1, LITE_DILATIONS_2),
  },
  feather: {
    id: 'feather',
    label: 'Feather',
    description: 'Compact (8/4 ch) — great balance for pedals & clean/crunch amps',
    config: makeTwoArrayConfig(8, 4, LITE_DILATIONS_1, LITE_DILATIONS_2),
  },
  lite: {
    id: 'lite',
    label: 'Lite',
    description: 'Medium (12/6 ch) — detailed high-gain response',
    config: makeTwoArrayConfig(12, 6, LITE_DILATIONS_1, LITE_DILATIONS_2),
  },
  standard: {
    id: 'standard',
    label: 'Standard',
    description: 'Full (16/8 ch) — studio-grade NAM WaveNet architecture',
    config: makeTwoArrayConfig(16, 8, STANDARD_DILATIONS, STANDARD_DILATIONS),
  },
}

export interface LayerOffsets {
  convWeight: number
  convWeightLen: number
  convBias: number
  convBiasLen: number
  inputMixinWeight: number
  inputMixinWeightLen: number
  layer1x1Weight: number
  layer1x1WeightLen: number
  layer1x1Bias: number
  layer1x1BiasLen: number
}

export interface LayerArrayOffsets {
  rechannelWeight: number
  rechannelWeightLen: number
  layers: LayerOffsets[]
  headRechannelWeight: number
  headRechannelWeightLen: number
  headRechannelBias: number
  headRechannelBiasLen: number
}

export interface WaveNetWeightLayout {
  arrays: LayerArrayOffsets[]
  headScaleOffset: number
  totalParams: number
}

/**
 * Computes deterministic flat-array offsets matching `nam::wavenet::WaveNet::set_weights_`
 * in `packages/core/third_party/nam-core/NAM/wavenet/model.cpp`.
 */
export function computeWaveNetWeightLayout(config: WaveNetConfig): WaveNetWeightLayout {
  let cursor = 0
  const arrays: LayerArrayOffsets[] = []

  for (const arr of config.layers) {
    const rechannelWeight = cursor
    const rechannelWeightLen = arr.channels * arr.input_size
    cursor += rechannelWeightLen

    const layers: LayerOffsets[] = []
    for (let i = 0; i < arr.dilations.length; i++) {
      const convWeight = cursor
      const convWeightLen = arr.channels * arr.channels * arr.kernel_size
      cursor += convWeightLen

      const convBias = cursor
      const convBiasLen = arr.channels
      cursor += convBiasLen

      const inputMixinWeight = cursor
      const inputMixinWeightLen = arr.channels * arr.condition_size
      cursor += inputMixinWeightLen

      const layer1x1Weight = cursor
      const layer1x1WeightLen = arr.channels * arr.channels
      cursor += layer1x1WeightLen

      const layer1x1Bias = cursor
      const layer1x1BiasLen = arr.channels
      cursor += layer1x1BiasLen

      layers.push({
        convWeight,
        convWeightLen,
        convBias,
        convBiasLen,
        inputMixinWeight,
        inputMixinWeightLen,
        layer1x1Weight,
        layer1x1WeightLen,
        layer1x1Bias,
        layer1x1BiasLen,
      })
    }

    const headRechannelWeight = cursor
    const headRechannelWeightLen = arr.head_size * arr.channels
    cursor += headRechannelWeightLen

    const headRechannelBias = cursor
    const headRechannelBiasLen = arr.head_bias ? arr.head_size : 0
    cursor += headRechannelBiasLen

    arrays.push({
      rechannelWeight,
      rechannelWeightLen,
      layers,
      headRechannelWeight,
      headRechannelWeightLen,
      headRechannelBias,
      headRechannelBiasLen,
    })
  }

  const headScaleOffset = cursor
  cursor += 1

  return {
    arrays,
    headScaleOffset,
    totalParams: cursor,
  }
}

export function computeParameterCount(config: WaveNetConfig): number {
  return computeWaveNetWeightLayout(config).totalParams
}

/**
 * Matches `nam::wavenet::WaveNet`'s `mPrewarmSamples` (receptive field).
 */
export function computeReceptiveField(config: WaveNetConfig): number {
  let rf = 1
  for (const arr of config.layers) {
    for (const d of arr.dilations) {
      rf += d * (arr.kernel_size - 1)
    }
  }
  return rf
}
