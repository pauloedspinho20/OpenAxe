import {
  computeWaveNetWeightLayout,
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
  architecture: 'WaveNet'
  sample_rate: number
  metadata: Record<string, unknown>
  config: WaveNetConfig
  weights: number[]
}

/**
 * Serializes trained WaveNet weights into a `.nam` v0.5.4 JSON string
 * accepted by `NeuralAmpModelerCore` (`openaxe_load_nam_model_json`) and Tone3000.
 */
export function serializeWaveNetToNamJson(
  config: WaveNetConfig,
  flatWeights: Float32Array,
  sampleRate: number,
  metadata: NamCaptureMetadata,
): string {
  const layout = computeWaveNetWeightLayout(config)
  if (flatWeights.length !== layout.totalParams) {
    throw new Error(
      `Weight length mismatch: expected ${layout.totalParams}, got ${flatWeights.length}`,
    )
  }

  const now = new Date()
  const metaObj: Record<string, unknown> = {
    name: metadata.name.trim() || 'OpenAxe Capture',
    modeled_by: metadata.modeledBy.trim() || 'OpenAxe User',
    gear_type: metadata.gearType,
    gear_make: metadata.gearMake.trim(),
    gear_model: metadata.gearModel.trim(),
    tone_type: metadata.toneType,
    date: {
      year: now.getUTCFullYear(),
      month: now.getUTCMonth() + 1,
      day: now.getUTCDate(),
      hour: now.getUTCHours(),
      minute: now.getUTCMinutes(),
      second: now.getUTCSeconds(),
    },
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

  const weights = new Array<number>(flatWeights.length)
  for (let i = 0; i < flatWeights.length; i++) {
    weights[i] = flatWeights[i]!
  }
  weights[layout.headScaleOffset] = config.head_scale

  const doc: NamDocument = {
    version: '0.5.4',
    architecture: 'WaveNet',
    sample_rate: Math.round(sampleRate),
    metadata: metaObj,
    config: {
      layers: config.layers.map((arr) => ({ ...arr, dilations: [...arr.dilations] })),
      head: null,
      head_scale: config.head_scale,
    },
    weights,
  }

  return JSON.stringify(doc)
}

export function deserializeNamWeights(json: string): {
  config: WaveNetConfig
  flatWeights: Float32Array
  sampleRate: number
} {
  const parsed = JSON.parse(json) as Partial<NamDocument>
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
    if ((head.kernel_size ?? 1) !== 1) throw unsupported('a head kernel larger than 1')

    const kernels = Array.isArray(l.kernel_sizes)
      ? (l.kernel_sizes as number[])
      : [l.kernel_size as number]
    if (kernels.some((k) => k !== kernels[0])) throw unsupported('mixed kernel sizes')
    const acts = (Array.isArray(l.activation) ? l.activation : [l.activation]).map((a) =>
      typeof a === 'string' ? a : (a as { type?: string } | null)?.type,
    )
    if (acts.some((a) => a !== 'Tanh'))
      throw unsupported(`activation ${acts.find((a) => a !== 'Tanh')}`)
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

    return {
      input_size: l.input_size as number,
      condition_size: l.condition_size as number,
      head_size: head.out_channels,
      channels,
      kernel_size: kernels[0]!,
      dilations: [...dilations],
      activation: 'Tanh',
      gated: false,
      head_bias: head.bias ?? true,
    }
  })
  return { layers: out, head: null, head_scale: (raw.head_scale as number) ?? 1 }
}
