import type { NamLoudnessMetadata } from './namLoudness'
import {
  LEAKY_RELU_SLOPE,
  computeWaveNetWeightLayout,
  headKernelSize,
  layerKernelSize,
  needsV07Schema,
  type WaveNetConfig,
  type WaveNetLayerArrayConfig,
} from './wavenetConfig'

/** NAM's own `GearType` / `ToneType` values (nam/models/metadata.py); other strings fail NAM's validation. */
export type NamGearType =
  'amp' | 'pedal' | 'pedal_amp' | 'amp_cab' | 'amp_pedal_cab' | 'preamp' | 'studio'
export type NamToneType = 'clean' | 'overdrive' | 'crunch' | 'hi_gain' | 'fuzz'

export interface NamCaptureMetadata {
  name: string
  modeledBy: string
  gearType: NamGearType
  gearMake: string
  gearModel: string
  toneType: NamToneType
  /** NAM `loudness`: dB RMS of the model's output on NAM's standard input (namLoudness.ts). */
  loudnessDb: number
  /** NAM `gain`, 0..1; omitted when unknown. */
  gain?: number | null
  inputLevelDbu?: number | null
  outputLevelDbu?: number | null
  validationEsr: number
}

export interface NamDocument {
  version: string
  architecture: 'WaveNet' | 'SlimmableContainer'
  sample_rate: number
  metadata: Record<string, unknown>
  config: unknown
  weights: number[]
}

function namDate(now: Date) {
  return {
    year: now.getUTCFullYear(),
    month: now.getUTCMonth() + 1,
    day: now.getUTCDate(),
    hour: now.getUTCHours(),
    minute: now.getUTCMinutes(),
    second: now.getUTCSeconds(),
  }
}

const INACTIVE_FILM = { active: false, shift: true, groups: 1 }
const FILM_KEYS = [
  'conv_pre_film',
  'conv_post_film',
  'input_mixin_pre_film',
  'input_mixin_post_film',
  'activation_pre_film',
  'activation_post_film',
  'layer1x1_post_film',
  'head1x1_post_film',
] as const

/**
 * One layer array in the v0.7 schema (neural-amp-modeler 0.13 /
 * NeuralAmpModelerCore 0.6+), written key for key the way NAM exports A2, so
 * NAM Core's A2 fast path (`is_a2_shape`) recognises our A2 models too.
 */
function layerArrayToV07(arr: WaveNetLayerArrayConfig): Record<string, unknown> {
  const n = arr.dilations.length
  const activation =
    arr.activation === 'LeakyReLU'
      ? { type: 'LeakyReLU', negative_slope: LEAKY_RELU_SLOPE }
      : { type: 'Tanh' }
  const out: Record<string, unknown> = {
    input_size: arr.input_size,
    condition_size: arr.condition_size,
    head: { out_channels: arr.head_size, kernel_size: headKernelSize(arr), bias: arr.head_bias },
    channels: arr.channels,
    kernel_sizes: arr.dilations.map((_, l) => layerKernelSize(arr, l)),
    dilations: [...arr.dilations],
    activation: Array.from({ length: n }, () => ({ ...activation })),
    bottleneck: arr.channels,
    head1x1: { active: false, out_channels: arr.head_size, groups: 1 },
    layer1x1: { active: true, groups: 1 },
    groups_input: 1,
    groups_input_mixin: 1,
  }
  for (const k of FILM_KEYS) out[k] = { ...INACTIVE_FILM }
  out.gating_mode = Array.from({ length: n }, () => 'none')
  out.secondary_activation = Array.from({ length: n }, () => null)
  out.slimmable = null
  return out
}

/** The `config` object of a WaveNet `.nam`: v0.5.4 for A1, v0.7 for A2-style networks. */
function waveNetConfigJson(config: WaveNetConfig): { version: string; config: unknown } {
  if (!needsV07Schema(config)) {
    return {
      version: '0.5.4',
      config: {
        layers: config.layers.map((arr) => ({
          input_size: arr.input_size,
          condition_size: arr.condition_size,
          head_size: arr.head_size,
          channels: arr.channels,
          kernel_size: arr.kernel_size,
          dilations: [...arr.dilations],
          activation: arr.activation,
          gated: arr.gated,
          head_bias: arr.head_bias,
        })),
        head: null,
        head_scale: config.head_scale,
      },
    }
  }
  return {
    version: '0.7.0',
    config: {
      layers: config.layers.map(layerArrayToV07),
      head: null,
      head_scale: config.head_scale,
    },
  }
}

function weightsArray(config: WaveNetConfig, flatWeights: Float32Array): number[] {
  const layout = computeWaveNetWeightLayout(config)
  if (flatWeights.length !== layout.totalParams) {
    throw new Error(
      `Weight length mismatch: expected ${layout.totalParams}, got ${flatWeights.length}`,
    )
  }
  const weights = Array.from(flatWeights)
  weights[layout.headScaleOffset] = config.head_scale
  return weights
}

/**
 * Serializes trained WaveNet weights into a `.nam` JSON string accepted by
 * `NeuralAmpModelerCore` (`openaxe_load_nam_model_json`) and Tone3000:
 * version 0.5.4 for A1 networks, 0.7.0 for A2-style ones.
 */
export function serializeWaveNetToNamJson(
  config: WaveNetConfig,
  flatWeights: Float32Array,
  sampleRate: number,
  metadata: NamCaptureMetadata,
): string {
  const weights = weightsArray(config, flatWeights)
  const { version, config: configJson } = waveNetConfigJson(config)
  const doc: NamDocument = {
    version,
    architecture: 'WaveNet',
    sample_rate: Math.round(sampleRate),
    metadata: buildMetadata(metadata, new Date()),
    config: configJson,
    weights,
  }
  return JSON.stringify(doc)
}

export interface ContainerSubmodel {
  config: WaveNetConfig
  weights: Float32Array
  /** This size plays while the player's slim-size setting is below `maxValue`. */
  maxValue: number
  /** NAM loudness/gain of this submodel; omitted when unknown. */
  loudness?: NamLoudnessMetadata | null
}

/**
 * Serializes several trained sizes as one NAM `SlimmableContainer` (v0.7),
 * laid out like neural-amp-modeler 0.13 / Tone3000's A2 exports: submodels in
 * ascending `max_value`, the last covering 1.0, each a complete WaveNet `.nam`
 * with its own loudness/gain; the container's metadata describes the largest.
 */
export function serializeContainerToNamJson(
  submodels: ContainerSubmodel[],
  sampleRate: number,
  metadata: NamCaptureMetadata,
): string {
  if (submodels.length === 0) throw new Error('A container needs at least one submodel')
  const sorted = [...submodels].sort((a, b) => a.maxValue - b.maxValue)
  if (sorted[sorted.length - 1]!.maxValue < 1) {
    throw new Error('The last submodel of a container must cover max_value 1')
  }
  const now = new Date()
  const sr = Math.round(sampleRate)
  const entries = sorted.map((sm) => {
    const { version, config } = waveNetConfigJson(sm.config)
    const subMeta: Record<string, unknown> = { date: namDate(now) }
    if (sm.loudness) {
      subMeta.loudness = sm.loudness.loudness
      if (sm.loudness.gain != null) subMeta.gain = sm.loudness.gain
    }
    return {
      max_value: sm.maxValue,
      model: {
        version,
        metadata: subMeta,
        architecture: 'WaveNet',
        config,
        weights: weightsArray(sm.config, sm.weights),
        sample_rate: sr,
      },
    }
  })
  const doc: NamDocument = {
    version: '0.7.0',
    architecture: 'SlimmableContainer',
    sample_rate: sr,
    metadata: buildMetadata(metadata, now),
    config: { submodels: entries },
    weights: [],
  }
  return JSON.stringify(doc)
}

function buildMetadata(metadata: NamCaptureMetadata, now: Date): Record<string, unknown> {
  const metaObj: Record<string, unknown> = {
    name: metadata.name.trim() || 'OpenAxe Capture',
    modeled_by: metadata.modeledBy.trim() || 'OpenAxe User',
    gear_type: metadata.gearType,
    gear_make: metadata.gearMake.trim(),
    gear_model: metadata.gearModel.trim(),
    tone_type: metadata.toneType,
    date: namDate(now),
    loudness: Number.isFinite(metadata.loudnessDb) ? metadata.loudnessDb : -18.0,
    validation_esr: metadata.validationEsr,
  }
  if (metadata.gain != null && Number.isFinite(metadata.gain)) {
    metaObj.gain = metadata.gain
  }
  if (metadata.inputLevelDbu != null && Number.isFinite(metadata.inputLevelDbu)) {
    metaObj.input_level_dbu = metadata.inputLevelDbu
  }
  if (metadata.outputLevelDbu != null && Number.isFinite(metadata.outputLevelDbu)) {
    metaObj.output_level_dbu = metadata.outputLevelDbu
  }
  return metaObj
}

export function deserializeNamWeights(json: string): {
  config: WaveNetConfig
  flatWeights: Float32Array
  sampleRate: number
} {
  let parsed = JSON.parse(json) as Partial<NamDocument>
  // A slimmable container: score its largest (last) submodel.
  if (parsed.architecture === 'SlimmableContainer') {
    const subs = (parsed.config as { submodels?: { model?: Partial<NamDocument> }[] } | undefined)
      ?.submodels
    const last = subs?.[subs.length - 1]?.model
    if (!last) throw new Error('SlimmableContainer has no submodels')
    const sampleRate = last.sample_rate ?? parsed.sample_rate
    parsed = { ...last, ...(sampleRate !== undefined ? { sample_rate: sampleRate } : {}) }
  }
  if (parsed.architecture !== 'WaveNet' || !parsed.config || !Array.isArray(parsed.weights)) {
    throw new Error('Not a valid WaveNet .nam file')
  }
  const config = normalizeWaveNetConfig(parsed.config as unknown as Record<string, unknown>)
  const layout = computeWaveNetWeightLayout(config)
  if (parsed.weights.length !== layout.totalParams) {
    throw new Error(
      `Weight count mismatch: expected ${layout.totalParams}, got ${parsed.weights.length}`,
    )
  }
  const flatWeights = Float32Array.from(parsed.weights)
  return {
    config,
    flatWeights,
    sampleRate: typeof parsed.sample_rate === 'number' ? parsed.sample_rate : 48000,
  }
}

const isInactive = (v: unknown) =>
  v == null || (typeof v === 'object' && (v as { active?: unknown }).active === false)

/**
 * Reads a WaveNet `.nam` config into the classic layout the in-app engine
 * implements. Files up to v0.5/0.6 already use it. v0.7 files (written by
 * current `nam-full`) describe the same network with more knobs: a `head`
 * object, per-layer `kernel_sizes` / `activation` / `gating_mode`, a
 * `bottleneck`, optional 1x1 layers and FiLM. With NAM's defaults (no FiLM,
 * no gating, Tanh, bottleneck = channels, layer1x1 on, head1x1 off, groups
 * of 1) the weights are laid out exactly as in the classic format, so those
 * map one-to-one. Anything else throws, naming the unsupported feature.
 */
export function normalizeWaveNetConfig(raw: Record<string, unknown>): WaveNetConfig {
  const layers = raw.layers
  if (!Array.isArray(layers) || layers.length === 0) {
    throw new Error('WaveNet config has no layer arrays')
  }
  if (raw.head != null) throw new Error('WaveNet post-head is not supported in-app')
  if (raw.condition_dsp != null) throw new Error('WaveNet condition DSP is not supported in-app')

  const out = layers.map((l: Record<string, unknown>, i): WaveNetLayerArrayConfig => {
    if (typeof l.head_size === 'number') return l as unknown as WaveNetLayerArrayConfig
    const where = `layer array ${i + 1}`
    const unsupported = (what: string) => new Error(`${where}: ${what} is not supported in-app`)
    const dilations = l.dilations as number[]
    const channels = l.channels as number
    const head = l.head as
      { out_channels?: number; kernel_size?: number; bias?: boolean } | undefined
    if (!head || typeof head.out_channels !== 'number') throw unsupported('a missing head')
    if (
      (head as { head_dilation?: number }).head_dilation != null &&
      (head as { head_dilation?: number }).head_dilation !== 1
    ) {
      throw unsupported('a dilated head')
    }

    const kernels = Array.isArray(l.kernel_sizes)
      ? (l.kernel_sizes as number[])
      : dilations.map(() => l.kernel_size as number)
    const actList = Array.isArray(l.activation) ? l.activation : [l.activation]
    const acts = actList.map((a) =>
      typeof a === 'string'
        ? { type: a, slope: LEAKY_RELU_SLOPE }
        : {
            type: (a as { type?: string } | null)?.type,
            slope: (a as { negative_slope?: number } | null)?.negative_slope ?? LEAKY_RELU_SLOPE,
          },
    )
    const kind = acts[0]?.type
    if (kind !== 'Tanh' && kind !== 'LeakyReLU') throw unsupported(`activation ${kind}`)
    if (acts.some((a) => a.type !== kind)) throw unsupported('mixed activations')
    if (kind === 'LeakyReLU' && acts.some((a) => Math.abs(a.slope - LEAKY_RELU_SLOPE) > 1e-6)) {
      throw unsupported(`a LeakyReLU slope other than ${LEAKY_RELU_SLOPE}`)
    }
    const gating = Array.isArray(l.gating_mode) ? (l.gating_mode as unknown[]) : []
    if (gating.some((g) => g !== 'none' && g != null) || l.gated === true)
      throw unsupported('gating')
    if (l.bottleneck != null && l.bottleneck !== channels) throw unsupported('a bottleneck')
    if (l.layer1x1 != null && (l.layer1x1 as { active?: boolean }).active === false) {
      throw unsupported('disabling the layer 1x1')
    }
    if (!isInactive(l.head1x1)) throw unsupported('a head 1x1')
    for (const g of ['groups_input', 'groups_input_mixin'] as const) {
      if (l[g] != null && l[g] !== 1) throw unsupported('grouped convolutions')
    }
    if (((l.layer1x1 as { groups?: number } | undefined)?.groups ?? 1) !== 1) {
      throw unsupported('grouped convolutions')
    }
    for (const [k, v] of Object.entries(l)) {
      if (k.endsWith('_film') && !isInactive(v)) throw unsupported('FiLM conditioning')
    }
    if (Array.isArray(l.secondary_activation) && l.secondary_activation.some((a) => a != null)) {
      throw unsupported('a secondary activation')
    }
    if (l.slimmable != null) throw unsupported('a slimmable layer')

    const mixedKernels = kernels.some((k) => k !== kernels[0])
    const headK = head.kernel_size ?? 1
    return {
      input_size: l.input_size as number,
      condition_size: l.condition_size as number,
      head_size: head.out_channels,
      channels,
      kernel_size: kernels[0]!,
      ...(mixedKernels ? { kernel_sizes: [...kernels] } : {}),
      dilations: [...dilations],
      activation: kind,
      gated: false,
      head_bias: head.bias ?? true,
      ...(headK !== 1 ? { head_kernel_size: headK } : {}),
    }
  })
  return { layers: out, head: null, head_scale: (raw.head_scale as number) ?? 1 }
}
