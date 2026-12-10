/**
 * Architecture families:
 * - A1: NAM's classic two-array WaveNet presets (Nano, Feather, Lite,
 *   Standard; neural-amp-modeler v0.10-v0.12), tanh, 1-tap heads.
 * - A2: NAM's current "packed" WaveNet (neural-amp-modeler 0.13, Tone3000's
 *   A2): one 23-layer array, LeakyReLU, per-layer kernel sizes and a 16-tap
 *   head conv, in two sizes (A2-Lite, 3 channels; A2-Full, 8 channels)
 *   usually shipped together as a SlimmableContainer.
 */
export type ArchitectureFamily = 'a1' | 'a2'
export type A1PresetId = 'nano' | 'feather' | 'lite' | 'standard'
/** `a2` trains both sizes into one container; the others train one size. */
export type A2PresetId = 'a2' | 'a2-full' | 'a2-lite'
export type WaveNetPresetId = A1PresetId | A2PresetId

export type WaveNetActivation = 'Tanh' | 'LeakyReLU'
/** LeakyReLU slope used by NAM's A2. */
export const LEAKY_RELU_SLOPE = 0.01

export interface WaveNetLayerArrayConfig {
  input_size: number
  condition_size: number
  head_size: number
  channels: number
  /** Kernel size of every layer, unless `kernel_sizes` gives one per layer. */
  kernel_size: number
  /** Per-layer kernel sizes (A2); overrides `kernel_size`. */
  kernel_sizes?: number[]
  dilations: number[]
  activation: WaveNetActivation
  gated: boolean
  head_bias: boolean
  /** Kernel of the head conv over the summed layer outputs (dilation 1); 1 when absent. */
  head_kernel_size?: number
}

/** Kernel size of layer `l` of a layer array. */
export function layerKernelSize(arr: WaveNetLayerArrayConfig, l: number): number {
  return arr.kernel_sizes?.[l] ?? arr.kernel_size
}

/** Kernel size of a layer array's head conv. */
export function headKernelSize(arr: WaveNetLayerArrayConfig): number {
  return arr.head_kernel_size ?? 1
}

/** True for configs only the v0.7 `.nam` schema can describe (A2-style). */
export function needsV07Schema(config: WaveNetConfig): boolean {
  return config.layers.some(
    (arr) =>
      arr.activation !== 'Tanh' ||
      headKernelSize(arr) !== 1 ||
      (arr.kernel_sizes?.some((k) => k !== arr.kernel_sizes![0]) ?? false),
  )
}

export interface WaveNetConfig {
  layers: WaveNetLayerArrayConfig[]
  head: null
  head_scale: number
}

export interface WaveNetPresetInfo {
  id: A1PresetId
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

export const WAVENET_PRESETS: Record<A1PresetId, WaveNetPresetInfo> = {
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

/** Per-layer kernel sizes of NAM's A2 (neural-amp-modeler 0.13 packed config). */
export const A2_KERNEL_SIZES = [
  6, 6, 6, 6, 6, 6, 6, 6, 6, 6, 6, 6, 6, 6, 15, 15, 6, 6, 6, 6, 6, 6, 6,
]
/** Per-layer dilations of NAM's A2. */
export const A2_DILATIONS = [
  1, 3, 7, 17, 41, 101, 239, 1, 3, 7, 17, 41, 101, 239, 1, 13, 1, 3, 7, 17, 41, 101, 239,
]
/** Kernel of A2's head conv. */
export const A2_HEAD_KERNEL = 16

/**
 * NAM's A2 network with `channels` channels (3 = A2-Lite, 8 = A2-Full): one
 * layer array, bottleneck = channels, LeakyReLU(0.01), no gating, layer1x1 on,
 * head1x1 off, and a 16-tap biased head conv to one output. This is exactly
 * the shape NeuralAmpModelerCore's A2 fast path recognises (a2_fast.cpp
 * `is_a2_shape`). head_scale starts at NAM's 0.01.
 */
export function makeA2Config(channels: number): WaveNetConfig {
  return {
    layers: [
      {
        input_size: 1,
        condition_size: 1,
        head_size: 1,
        channels,
        kernel_size: A2_KERNEL_SIZES[0]!,
        kernel_sizes: [...A2_KERNEL_SIZES],
        dilations: [...A2_DILATIONS],
        activation: 'LeakyReLU',
        gated: false,
        head_bias: true,
        head_kernel_size: A2_HEAD_KERNEL,
      },
    ],
    head: null,
    head_scale: 0.01,
  }
}

export interface A2SubmodelInfo {
  label: string
  config: WaveNetConfig
  /** The container's `max_value`: this size plays below this slim-size setting. */
  maxValue: number
}

export const A2_LITE: A2SubmodelInfo = { label: 'A2-Lite', config: makeA2Config(3), maxValue: 0.5 }
export const A2_FULL: A2SubmodelInfo = { label: 'A2-Full', config: makeA2Config(8), maxValue: 1 }

export interface ArchitectureChoice {
  id: WaveNetPresetId
  family: ArchitectureFamily
  label: string
  description: string
  /** Networks trained together; the last is the primary (largest) one. */
  submodels: A2SubmodelInfo[]
  /** Export all submodels as one NAM SlimmableContainer. */
  container: boolean
}

const a1Choice = (p: WaveNetPresetInfo): ArchitectureChoice => ({
  id: p.id,
  family: 'a1',
  label: p.label,
  description: p.description,
  submodels: [{ label: p.label, config: p.config, maxValue: 1 }],
  container: false,
})

export const ARCHITECTURES: Record<WaveNetPresetId, ArchitectureChoice> = {
  nano: a1Choice(WAVENET_PRESETS.nano),
  feather: a1Choice(WAVENET_PRESETS.feather),
  lite: a1Choice(WAVENET_PRESETS.lite),
  standard: a1Choice(WAVENET_PRESETS.standard),
  a2: {
    id: 'a2',
    family: 'a2',
    label: 'A2 (Lite + Full)',
    description:
      'NAM 0.13 / Tone3000 A2 — both sizes trained together into one slimmable file; players pick the size',
    submodels: [A2_LITE, A2_FULL],
    container: true,
  },
  'a2-full': {
    id: 'a2-full',
    family: 'a2',
    label: 'A2-Full',
    description: 'A2, 8 channels only — the full-quality A2 network',
    submodels: [A2_FULL],
    container: false,
  },
  'a2-lite': {
    id: 'a2-lite',
    family: 'a2',
    label: 'A2-Lite',
    description: 'A2, 3 channels only — very low CPU',
    submodels: [A2_LITE],
    container: false,
  },
}

export const FAMILY_DEFAULT: Record<ArchitectureFamily, WaveNetPresetId> = {
  a1: 'feather',
  a2: 'a2',
}

export function architecturesOf(family: ArchitectureFamily): ArchitectureChoice[] {
  return Object.values(ARCHITECTURES).filter((a) => a.family === family)
}

export function isPresetId(v: unknown): v is WaveNetPresetId {
  return typeof v === 'string' && v in ARCHITECTURES
}

/** The largest network of a choice: it drives the chart and the A/B preview. */
export function primaryConfig(choice: ArchitectureChoice): WaveNetConfig {
  return choice.submodels[choice.submodels.length - 1]!.config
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
      const convWeightLen = arr.channels * arr.channels * layerKernelSize(arr, i)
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
    const headRechannelWeightLen = arr.head_size * arr.channels * headKernelSize(arr)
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
 * Matches `nam::wavenet::WaveNet`'s `mPrewarmSamples` (receptive field):
 * 1 + every layer's look-back + every head conv's (kernel - 1).
 */
export function computeReceptiveField(config: WaveNetConfig): number {
  let rf = 1
  for (const arr of config.layers) {
    arr.dilations.forEach((d, l) => {
      rf += d * (layerKernelSize(arr, l) - 1)
    })
    rf += headKernelSize(arr) - 1
  }
  return rf
}
