/**
 * I/O state: device enumeration, input gain/trim, multi-input / multi-output
 * rail port mappings (issue #697, up to 4 IN / 4 OUT on the 4×10 grid), and
 * latency configuration. Lives outside the engine so it can be configured
 * while the engine is off.
 */
import { create } from 'zustand'
import { persist } from 'zustand/middleware'
import type { InputChannelMode, OutputChannelMode } from './channelRouting'
import { MAX_RAIL_INPUTS, MAX_RAIL_OUTPUTS } from '../engine/gridConfig'

export type { InputChannelMode, OutputChannelMode }

export type LatencyHint = 'interactive' | 'balanced' | 'playback'

export interface IODevice {
  deviceId: string
  label: string
  groupId: string
  /** The OS default device (native shell only; browsers list it first or as `default`). */
  isDefault?: boolean
  inputChannels?: number
  outputChannels?: number
}

export interface RailInputPort {
  /** Logical port index 0..3 (IN 1..4). */
  port: number
  channel: InputChannelMode
  label: string
  trim: number
  muted: boolean
}

export interface RailOutputPort {
  /** Logical port index 0..3 (OUT 1..4). */
  port: number
  channel: OutputChannelMode
  label: string
  level: number
  muted: boolean
  /** Plays as early as it can, instead of waiting to leave in time with the other outputs. */
  lowLatency: boolean
}

const DEFAULT_RAIL_INPUTS: RailInputPort[] = [
  { port: 0, channel: 'l', label: '', trim: 1, muted: false },
]

const DEFAULT_RAIL_OUTPUTS: RailOutputPort[] = [
  { port: 0, channel: 'stereo', label: '', level: 1, muted: false, lowLatency: false },
]

function nextDefaultInputChannel(
  existing: readonly RailInputPort[],
  maxCh: number,
): InputChannelMode {
  const used = new Set(existing.map((p) => p.channel))
  const candidates: InputChannelMode[] = ['r', 'l']
  for (let c = 3; c <= Math.max(4, maxCh); c++) candidates.push(`ch${c}`)
  for (const cand of candidates) {
    if (!used.has(cand)) return cand
  }
  return 'r'
}

function nextDefaultOutputChannel(
  existing: readonly RailOutputPort[],
  maxCh: number,
): OutputChannelMode {
  const used = new Set(existing.map((p) => p.channel))
  const candidates: OutputChannelMode[] = []
  for (let a = 3; a + 1 <= Math.max(4, maxCh); a += 2) candidates.push(`pair${a}-${a + 1}`)
  for (let c = 3; c <= Math.max(4, maxCh); c++) candidates.push(`ch${c}`)
  candidates.push('r', 'l', 'stereo')
  for (const cand of candidates) {
    if (!used.has(cand)) return cand
  }
  return 'stereo'
}

export interface IOState {
  inputDeviceId: string
  outputDeviceId: string
  inputGain: number
  inputChannel: InputChannelMode
  outputChannel: OutputChannelMode
  /** Multi-input logical rail ports (issue #697). Port 0 always present and synced with inputChannel/inputGain. */
  railInputs: RailInputPort[]
  /** Multi-output logical rail ports (issue #697). Port 0 always present and synced with outputChannel. */
  railOutputs: RailOutputPort[]
  /** Which logical input port (0..3) drives Tuner / DI Audition when >1 input is active. */
  tunerInputPort: number
  latencyHint: LatencyHint
  micError: string | null
  /** Ephemeral (not persisted) — detected physical channel counts for the active I/O. */
  maxInputChannels: number
  maxOutputChannels: number
  /**
   * Ephemeral — input channels the open device says it supports
   * (`MediaTrackCapabilities.channelCount.max`), 0 when the browser doesn't
   * say. Above maxInputChannels means the browser holds channels back.
   */
  deviceInputChannels: number
  /** Ephemeral (not persisted) — populated by useAudioIO on mount and on devicechange. */
  inputDevices: IODevice[]
  outputDevices: IODevice[]
  /**
   * Built-in mic + speakers pairs the user chose to unmute anyway (issue #422),
   * keyed by `feedbackPairKey`. Session only (never persisted).
   */
  micFeedbackAckedPairs: string[]
}

export interface IOActions {
  setInputDevice: (id: string) => void
  setOutputDevice: (id: string) => void
  setInputGain: (gain: number) => void
  setInputChannel: (mode: InputChannelMode) => void
  setOutputChannel: (mode: OutputChannelMode) => void
  addRailInput: () => void
  removeRailInput: (port: number) => void
  updateRailInput: (port: number, patch: Partial<Omit<RailInputPort, 'port'>>) => void
  addRailOutput: () => void
  removeRailOutput: (port: number) => void
  updateRailOutput: (port: number, patch: Partial<Omit<RailOutputPort, 'port'>>) => void
  setTunerInputPort: (port: number) => void
  setChannelCounts: (inputChannels: number, outputChannels: number) => void
  setDeviceInputChannels: (channels: number) => void
  setLatencyHint: (hint: LatencyHint) => void
  setMicError: (error: string | null) => void
  /** Populate the device lists from a MediaDevices.enumerateDevices() result. */
  setDeviceLists: (inputs: IODevice[], outputs: IODevice[]) => void
  /** Unmute a built-in mic + speakers pair until the next reload (see micFeedbackGuard). */
  acknowledgeMicFeedbackPair: (pairKey: string) => void
}

type IOStore = IOState & IOActions

/**
 * Gain for a playing DI take. It plays into the input the tuner / DI target
 * names; IN 2-4 apply their own trim in the core, so only IN 1 needs its here.
 */
export function diInputGain(state: Pick<IOState, 'tunerInputPort' | 'inputGain'>): number {
  return state.tunerInputPort > 0 ? 1 : state.inputGain
}

const IDLE: IOState = {
  inputDeviceId: '',
  outputDeviceId: '',
  inputGain: 1,
  inputChannel: 'l',
  outputChannel: 'stereo',
  railInputs: DEFAULT_RAIL_INPUTS,
  railOutputs: DEFAULT_RAIL_OUTPUTS,
  tunerInputPort: 0,
  latencyHint: 'interactive',
  micError: null,
  maxInputChannels: 2,
  maxOutputChannels: 2,
  deviceInputChannels: 0,
  inputDevices: [],
  outputDevices: [],
  micFeedbackAckedPairs: [],
}

function normalizeRailInputs(
  inputs: RailInputPort[] | undefined,
  fallbackChannel: InputChannelMode,
  fallbackGain: number,
): RailInputPort[] {
  const list = Array.isArray(inputs) && inputs.length > 0 ? inputs : []
  const byPort = new Map<number, RailInputPort>()
  for (const item of list) {
    if (
      item &&
      Number.isInteger(item.port) &&
      item.port >= 0 &&
      item.port < MAX_RAIL_INPUTS &&
      !byPort.has(item.port)
    ) {
      byPort.set(item.port, {
        port: item.port,
        channel: item.channel || (item.port === 0 ? fallbackChannel : 'r'),
        label: typeof item.label === 'string' ? item.label : '',
        trim: typeof item.trim === 'number' && Number.isFinite(item.trim) ? item.trim : 1,
        muted: Boolean(item.muted),
      })
    }
  }
  if (!byPort.has(0)) {
    byPort.set(0, {
      port: 0,
      channel: fallbackChannel,
      label: '',
      trim: fallbackGain,
      muted: false,
    })
  }
  return [...byPort.values()].sort((a, b) => a.port - b.port)
}

function normalizeRailOutputs(
  outputs: RailOutputPort[] | undefined,
  fallbackChannel: OutputChannelMode,
): RailOutputPort[] {
  const list = Array.isArray(outputs) && outputs.length > 0 ? outputs : []
  const byPort = new Map<number, RailOutputPort>()
  for (const item of list) {
    if (
      item &&
      Number.isInteger(item.port) &&
      item.port >= 0 &&
      item.port < MAX_RAIL_OUTPUTS &&
      !byPort.has(item.port)
    ) {
      byPort.set(item.port, {
        port: item.port,
        channel: item.channel || (item.port === 0 ? fallbackChannel : 'stereo'),
        label: typeof item.label === 'string' ? item.label : '',
        level: typeof item.level === 'number' && Number.isFinite(item.level) ? item.level : 1,
        muted: Boolean(item.muted),
        lowLatency: Boolean(item.lowLatency),
      })
    }
  }
  if (!byPort.has(0)) {
    byPort.set(0, {
      port: 0,
      channel: fallbackChannel,
      label: '',
      level: 1,
      muted: false,
      lowLatency: false,
    })
  }
  return [...byPort.values()].sort((a, b) => a.port - b.port)
}

export const useIOStore = create<IOStore>()(
  persist(
    (set) => ({
      ...IDLE,

      setInputDevice: (inputDeviceId) => set({ inputDeviceId, micError: null }),
      setOutputDevice: (outputDeviceId) => set({ outputDeviceId }),
      setInputGain: (inputGain) =>
        set((state) => {
          if (Object.is(state.inputGain, inputGain)) return state
          const railInputs = state.railInputs.map((p) =>
            p.port === 0 ? { ...p, trim: inputGain } : p,
          )
          return { inputGain, railInputs }
        }),
      setInputChannel: (inputChannel) =>
        set((state) => ({
          inputChannel,
          railInputs: state.railInputs.map((p) =>
            p.port === 0 ? { ...p, channel: inputChannel } : p,
          ),
        })),
      setOutputChannel: (outputChannel) =>
        set((state) => ({
          outputChannel,
          railOutputs: state.railOutputs.map((p) =>
            p.port === 0 ? { ...p, channel: outputChannel } : p,
          ),
        })),

      addRailInput: () =>
        set((state) => {
          if (state.railInputs.length >= MAX_RAIL_INPUTS) return state
          const usedPorts = new Set(state.railInputs.map((p) => p.port))
          let nextPort = 0
          while (usedPorts.has(nextPort) && nextPort < MAX_RAIL_INPUTS) nextPort++
          if (nextPort >= MAX_RAIL_INPUTS) return state
          const channel = nextDefaultInputChannel(state.railInputs, state.maxInputChannels)
          const next: RailInputPort = { port: nextPort, channel, label: '', trim: 1, muted: false }
          return {
            railInputs: [...state.railInputs, next].sort((a, b) => a.port - b.port),
          }
        }),

      removeRailInput: (port) =>
        set((state) => {
          if (port === 0) return state
          const next = state.railInputs.filter((p) => p.port !== port)
          const tunerInputPort = state.tunerInputPort === port ? 0 : state.tunerInputPort
          return { railInputs: next, tunerInputPort }
        }),

      updateRailInput: (port, patch) =>
        set((state) => {
          const railInputs = state.railInputs.map((p) => (p.port === port ? { ...p, ...patch } : p))
          const p0 = railInputs.find((p) => p.port === 0)
          return {
            railInputs,
            ...(port === 0 && p0 ? { inputChannel: p0.channel, inputGain: p0.trim } : {}),
          }
        }),

      addRailOutput: () =>
        set((state) => {
          if (state.railOutputs.length >= MAX_RAIL_OUTPUTS) return state
          const usedPorts = new Set(state.railOutputs.map((p) => p.port))
          let nextPort = 0
          while (usedPorts.has(nextPort) && nextPort < MAX_RAIL_OUTPUTS) nextPort++
          if (nextPort >= MAX_RAIL_OUTPUTS) return state
          const channel = nextDefaultOutputChannel(state.railOutputs, state.maxOutputChannels)
          const next: RailOutputPort = {
            port: nextPort,
            channel,
            label: '',
            level: 1,
            muted: false,
            lowLatency: false,
          }
          return {
            railOutputs: [...state.railOutputs, next].sort((a, b) => a.port - b.port),
          }
        }),

      removeRailOutput: (port) =>
        set((state) => {
          if (port === 0) return state
          return { railOutputs: state.railOutputs.filter((p) => p.port !== port) }
        }),

      updateRailOutput: (port, patch) =>
        set((state) => {
          const railOutputs = state.railOutputs.map((p) =>
            p.port === port ? { ...p, ...patch } : p,
          )
          const p0 = railOutputs.find((p) => p.port === 0)
          return {
            railOutputs,
            ...(port === 0 && p0 ? { outputChannel: p0.channel } : {}),
          }
        }),

      setTunerInputPort: (port) =>
        set((state) => {
          const clamped = Math.max(0, Math.min(MAX_RAIL_INPUTS - 1, Math.floor(port)))
          return state.tunerInputPort === clamped ? state : { tunerInputPort: clamped }
        }),

      setChannelCounts: (inputChannels, outputChannels) =>
        set((state) => {
          const nextIn = Math.max(1, Math.floor(inputChannels || 2))
          const nextOut = Math.max(1, Math.floor(outputChannels || 2))
          return state.maxInputChannels === nextIn && state.maxOutputChannels === nextOut
            ? state
            : { maxInputChannels: nextIn, maxOutputChannels: nextOut }
        }),
      setDeviceInputChannels: (channels) =>
        set((state) => {
          const next = Number.isFinite(channels) && channels > 0 ? Math.floor(channels) : 0
          return state.deviceInputChannels === next ? state : { deviceInputChannels: next }
        }),
      setLatencyHint: (latencyHint) => set({ latencyHint }),
      setMicError: (micError) => set({ micError }),
      setDeviceLists: (inputDevices, outputDevices) => set({ inputDevices, outputDevices }),
      acknowledgeMicFeedbackPair: (pairKey) =>
        set((state) =>
          state.micFeedbackAckedPairs.includes(pairKey)
            ? state
            : { micFeedbackAckedPairs: [...state.micFeedbackAckedPairs, pairKey] },
        ),
    }),
    {
      name: 'openaxe-io',
      partialize: (state) => ({
        inputDeviceId: state.inputDeviceId,
        outputDeviceId: state.outputDeviceId,
        inputGain: state.inputGain,
        inputChannel: state.inputChannel,
        outputChannel: state.outputChannel,
        railInputs: state.railInputs,
        railOutputs: state.railOutputs,
        tunerInputPort: state.tunerInputPort,
        latencyHint: state.latencyHint,
      }),
      merge: (persisted, current) => {
        const p = (persisted ?? {}) as Partial<IOStore>
        const inputChannel = p.inputChannel ?? current.inputChannel
        const outputChannel = p.outputChannel ?? current.outputChannel
        const inputGain = typeof p.inputGain === 'number' ? p.inputGain : current.inputGain
        const railInputs = normalizeRailInputs(p.railInputs, inputChannel, inputGain)
        const railOutputs = normalizeRailOutputs(p.railOutputs, outputChannel)
        return {
          ...current,
          ...p,
          inputChannel: railInputs[0]!.channel,
          inputGain: railInputs[0]!.trim,
          outputChannel: railOutputs[0]!.channel,
          railInputs,
          railOutputs,
          tunerInputPort:
            typeof p.tunerInputPort === 'number' &&
            railInputs.some((r) => r.port === p.tunerInputPort)
              ? p.tunerInputPort
              : 0,
          micFeedbackAckedPairs: [],
        }
      },
    },
  ),
)
