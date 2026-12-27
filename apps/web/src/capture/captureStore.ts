import { create } from 'zustand'

import { useCaptureActivity } from './captureActivity'
import { autoDelaySamples, type CaptureAnalysisResult } from './captureWasm'
import type { TrainProgress } from './trainer/cpuTrainer'
import type { NamLoudnessMetadata } from './trainer/namLoudness'
import {
  serializeContainerToNamJson,
  serializeWaveNetToNamJson,
  type ContainerSubmodel,
  type NamCaptureMetadata,
} from './trainer/namSerializer'
import type { WaveNetConfig, WaveNetPresetId } from './trainer/wavenetConfig'

export interface LoadedCaptureWav {
  name: string
  samples: Float32Array
  sampleRate: number
  sourceChannels: number
  durationSec: number
}

export type CaptureTrainingStatus = 'idle' | 'training' | 'done' | 'error' | 'cancelled'

export interface CaptureHistoryPoint {
  epoch: number
  trainEsr: number
  valEsr: number
  /** Validation ESR of each companion network (e.g. A2-Lite), when training several. */
  companionValEsr?: number[]
}

export interface CaptureState {
  inputWav: LoadedCaptureWav | null
  outputWav: LoadedCaptureWav | null
  analysis: CaptureAnalysisResult | null
  manualDelaySamples: number
  invertPolarity: boolean
  /** Stretch the output to undo measured clock drift (see applyCaptureAlignment). */
  correctClockDrift: boolean
  analyzing: boolean

  preset: WaveNetPresetId
  epochs: number
  learningRate: number
  /** Add NAM's multi-resolution STFT term (mrstft_weight 0.0005) to the loss. */
  spectralLoss: boolean
  backend: 'auto' | 'webgpu' | 'cpu' | 'cli'
  webGpuSupported: boolean | null

  trainingStatus: CaptureTrainingStatus
  progress: TrainProgress | null
  history: CaptureHistoryPoint[]
  trainingError: string | null

  trainedWeights: Float32Array | null
  trainedConfig: WaveNetConfig | null
  /**
   * Every size of a slimmable (A2) run, primary included; the `.nam` is then a
   * SlimmableContainer. Null for a single network.
   */
  trainedSubmodels: ContainerSubmodel[] | null
  trainedSampleRate: number
  validationInput: Float32Array | null
  validationTarget: Float32Array | null
  validationPred: Float32Array | null
  /** The last run's validation re-used training audio (capture too short to hold any out). */
  validationOverlapsTraining: boolean
  namJson: string | null
  savedAssetId: string | null

  metadata: NamCaptureMetadata

  setInputWav: (wav: LoadedCaptureWav | null) => void
  setOutputWav: (wav: LoadedCaptureWav | null) => void
  setAnalysis: (analysis: CaptureAnalysisResult | null) => void
  setAnalyzing: (analyzing: boolean) => void
  setManualDelaySamples: (delay: number) => void
  setInvertPolarity: (invert: boolean) => void
  setCorrectClockDrift: (correct: boolean) => void
  setPreset: (preset: WaveNetPresetId) => void
  setEpochs: (epochs: number) => void
  setLearningRate: (lr: number) => void
  setSpectralLoss: (on: boolean) => void
  setBackend: (backend: 'auto' | 'webgpu' | 'cpu' | 'cli') => void
  setWebGpuSupported: (supported: boolean) => void

  /** Starts a run; a resumed one passes the chart history it continues. */
  beginTraining: (history?: CaptureHistoryPoint[]) => void
  pushProgress: (progress: TrainProgress) => void
  completeTraining: (payload: {
    weights: Float32Array
    config: WaveNetConfig
    sampleRate: number
    bestValEsr: number
    validationInput: Float32Array
    validationTarget: Float32Array
    validationPred: Float32Array
    validationOverlapsTraining?: boolean
    /** NAM-style loudness/gain of the trained model; replaces the recording's loudness. */
    namLoudness?: NamLoudnessMetadata | null
    /** All sizes (primary included) to export as one SlimmableContainer. */
    submodels?: ContainerSubmodel[] | null
  }) => void
  completeCliTraining: (payload: {
    namJson: string
    sampleRate: number
    weights?: Float32Array
    config?: WaveNetConfig
    validationEsr?: number
    validationInput?: Float32Array
    validationTarget?: Float32Array
    validationPred?: Float32Array
    validationOverlapsTraining?: boolean
  }) => void
  failTraining: (message: string, aborted: boolean) => void
  updateMetadata: (patch: Partial<NamCaptureMetadata>) => void
  setSavedAssetId: (id: string | null) => void
  resetAll: () => void
}

const DEFAULT_METADATA: NamCaptureMetadata = {
  name: 'Custom Amp Capture',
  modeledBy: 'OpenAxe User',
  gearType: 'amp',
  gearMake: '',
  gearModel: '',
  toneType: 'crunch',
  loudnessDb: -18,
  inputLevelDbu: null,
  outputLevelDbu: null,
  validationEsr: 0,
}

function buildNamJson(
  config: WaveNetConfig,
  weights: Float32Array,
  submodels: ContainerSubmodel[] | null,
  sampleRate: number,
  metadata: NamCaptureMetadata,
): string {
  return submodels && submodels.length > 0
    ? serializeContainerToNamJson(submodels, sampleRate, metadata)
    : serializeWaveNetToNamJson(config, weights, sampleRate, metadata)
}

export const useCaptureStore = create<CaptureState>((set, get) => ({
  inputWav: null,
  outputWav: null,
  analysis: null,
  manualDelaySamples: 0,
  invertPolarity: false,
  correctClockDrift: true,
  analyzing: false,

  preset: 'feather',
  epochs: 80,
  learningRate: 0.004,
  spectralLoss: true,
  backend: 'auto',
  webGpuSupported: null,

  trainingStatus: 'idle',
  progress: null,
  history: [],
  trainingError: null,

  trainedWeights: null,
  trainedConfig: null,
  trainedSubmodels: null,
  trainedSampleRate: 48000,
  validationInput: null,
  validationTarget: null,
  validationPred: null,
  validationOverlapsTraining: false,
  namJson: null,
  savedAssetId: null,

  metadata: { ...DEFAULT_METADATA },

  setInputWav: (wav) =>
    set({
      inputWav: wav,
      analysis: null,
      trainingStatus: 'idle',
      namJson: null,
      savedAssetId: null,
    }),

  setOutputWav: (wav) =>
    set({
      outputWav: wav,
      analysis: null,
      trainingStatus: 'idle',
      namJson: null,
      savedAssetId: null,
    }),

  setAnalysis: (analysis) =>
    set((s) => ({
      analysis,
      manualDelaySamples: analysis ? autoDelaySamples(analysis) : 0,
      invertPolarity: analysis ? analysis.polarityInverted : false,
      correctClockDrift: true,
      metadata: analysis ? { ...s.metadata, loudnessDb: analysis.loudnessDb } : s.metadata,
    })),

  setAnalyzing: (analyzing) => set({ analyzing }),
  setManualDelaySamples: (manualDelaySamples) => set({ manualDelaySamples }),
  setInvertPolarity: (invertPolarity) => set({ invertPolarity }),
  setCorrectClockDrift: (correctClockDrift) => set({ correctClockDrift }),
  setPreset: (preset) => set({ preset }),
  setEpochs: (epochs) => set({ epochs }),
  setLearningRate: (learningRate) => set({ learningRate }),
  setSpectralLoss: (spectralLoss) => set({ spectralLoss }),
  setBackend: (backend) => set({ backend }),
  setWebGpuSupported: (webGpuSupported) => set({ webGpuSupported }),

  beginTraining: (history = []) =>
    set({
      trainingStatus: 'training',
      progress: null,
      history: [...history],
      trainingError: null,
      validationOverlapsTraining: false,
      namJson: null,
      savedAssetId: null,
    }),

  pushProgress: (progress) =>
    set((s) => ({
      progress,
      history: [
        ...s.history,
        {
          epoch: progress.epoch,
          trainEsr: progress.trainEsr,
          valEsr: progress.valEsr,
          ...(progress.companions
            ? { companionValEsr: progress.companions.map((c) => c.valEsr) }
            : {}),
        },
      ],
    })),

  completeTraining: ({
    weights,
    config,
    sampleRate,
    bestValEsr,
    validationInput,
    validationTarget,
    validationPred,
    validationOverlapsTraining = false,
    namLoudness = null,
    submodels = null,
  }) => {
    const nextMeta: NamCaptureMetadata = {
      ...get().metadata,
      validationEsr: bestValEsr,
      // Without NAM's standard input, keep the recording's loudness as an
      // approximation and drop any gain left from an earlier model.
      ...(namLoudness
        ? { loudnessDb: namLoudness.loudness, gain: namLoudness.gain }
        : { gain: null }),
    }
    const namJson = buildNamJson(config, weights, submodels, sampleRate, nextMeta)
    set({
      trainingStatus: 'done',
      trainedWeights: weights,
      trainedConfig: config,
      trainedSubmodels: submodels,
      trainedSampleRate: sampleRate,
      validationInput,
      validationTarget,
      validationPred,
      validationOverlapsTraining,
      metadata: nextMeta,
      namJson,
      savedAssetId: null,
    })
  },

  completeCliTraining: ({
    namJson,
    sampleRate,
    weights,
    config,
    validationEsr,
    validationInput,
    validationTarget,
    validationPred,
    validationOverlapsTraining = false,
  }) => {
    const nextMeta: NamCaptureMetadata = {
      ...get().metadata,
      ...(validationEsr !== undefined ? { validationEsr } : {}),
    }
    set({
      trainingStatus: 'done',
      trainedWeights: weights ?? null,
      trainedConfig: config ?? null,
      trainedSubmodels: null,
      trainedSampleRate: sampleRate,
      validationInput: validationInput ?? null,
      validationTarget: validationTarget ?? null,
      validationPred: validationPred ?? null,
      validationOverlapsTraining,
      metadata: nextMeta,
      namJson,
      savedAssetId: null,
    })
  },

  failTraining: (message, aborted) =>
    set({
      trainingStatus: aborted ? 'cancelled' : 'error',
      trainingError: aborted ? null : message,
    }),

  updateMetadata: (patch) =>
    set((s) => {
      const metadata = { ...s.metadata, ...patch }
      let namJson = s.namJson
      if (s.trainedWeights && s.trainedConfig) {
        namJson = buildNamJson(
          s.trainedConfig,
          s.trainedWeights,
          s.trainedSubmodels,
          s.trainedSampleRate,
          metadata,
        )
      }
      return { metadata, namJson }
    }),

  setSavedAssetId: (savedAssetId) => set({ savedAssetId }),

  resetAll: () =>
    set({
      inputWav: null,
      outputWav: null,
      analysis: null,
      manualDelaySamples: 0,
      invertPolarity: false,
      correctClockDrift: true,
      analyzing: false,
      trainingStatus: 'idle',
      progress: null,
      history: [],
      trainingError: null,
      trainedWeights: null,
      trainedConfig: null,
      trainedSubmodels: null,
      validationInput: null,
      validationTarget: null,
      validationPred: null,
      validationOverlapsTraining: false,
      namJson: null,
      savedAssetId: null,
      metadata: { ...DEFAULT_METADATA },
    }),
}))

useCaptureStore.subscribe(({ trainingStatus }) => {
  const training = trainingStatus === 'training'
  if (useCaptureActivity.getState().training !== training) useCaptureActivity.setState({ training })
})
