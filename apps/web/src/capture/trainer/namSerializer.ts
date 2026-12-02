import { computeWaveNetWeightLayout, type WaveNetConfig } from './wavenetConfig'

export type NamGearType = 'amp' | 'amp-cab' | 'pedal' | 'outboard'
export type NamToneType = 'clean' | 'crunch' | 'overdrive' | 'high-gain' | 'fuzz' | 'bass'

export interface NamCaptureMetadata {
  name: string
  modeledBy: string
  gearType: NamGearType
  gearMake: string
  gearModel: string
  toneType: NamToneType
  loudnessDb: number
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
  const layout = computeWaveNetWeightLayout(parsed.config)
  if (parsed.weights.length !== layout.totalParams) {
    throw new Error(
      `Weight count mismatch: expected ${layout.totalParams}, got ${parsed.weights.length}`,
    )
  }
  const flatWeights = Float32Array.from(parsed.weights)
  return {
    config: parsed.config,
    flatWeights,
    sampleRate: typeof parsed.sample_rate === 'number' ? parsed.sample_rate : 48000,
  }
}
