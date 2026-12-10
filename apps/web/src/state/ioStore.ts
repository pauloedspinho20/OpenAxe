/**
 * I/O state: device enumeration, input gain/trim, output routing, and
 * latency configuration. Lives outside the engine so it can be configured
 * while the engine is off. Device lists are ephemeral (not persisted) since
 * device IDs change across sessions; selected IDs, gain and latency are
 * persisted so the user's preferences survive reload.
 *
 * Input and output device selections are independent. On the web they map to
 * getUserMedia + setSinkId (two independent choices); on the native desktop
 * shell they map to the C++ core's separate input/output device names
 * (AudioIO::Open pairs an input endpoint with an output endpoint). A previous
 * RtAudio-era restriction (issue #53) forcing a single duplex device is gone
 * since the miniaudio backend (issue #374; formerly JUCE) — see apps/desktop/src/audio.cpp.
 */
import { create } from 'zustand'
import { persist } from 'zustand/middleware'
import type { InputChannelMode, OutputChannelMode } from './channelRouting'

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

export interface IOState {
  inputDeviceId: string
  outputDeviceId: string
  inputGain: number
  inputChannel: InputChannelMode
  outputChannel: OutputChannelMode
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
   * keyed by `feedbackPairKey`. Session only (never persisted): after a reload
   * the input starts muted and the notice shows again while the pair is selected.
   */
  micFeedbackAckedPairs: string[]
}

export interface IOActions {
  setInputDevice: (id: string) => void
  setOutputDevice: (id: string) => void
  setInputGain: (gain: number) => void
  setInputChannel: (mode: InputChannelMode) => void
  setOutputChannel: (mode: OutputChannelMode) => void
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

const IDLE: IOState = {
  inputDeviceId: '',
  outputDeviceId: '',
  inputGain: 1,
  inputChannel: 'l',
  outputChannel: 'stereo',
  latencyHint: 'interactive',
  micError: null,
  maxInputChannels: 2,
  maxOutputChannels: 2,
  deviceInputChannels: 0,
  inputDevices: [],
  outputDevices: [],
  micFeedbackAckedPairs: [],
}

export const useIOStore = create<IOStore>()(
  persist(
    (set) => ({
      ...IDLE,

      setInputDevice: (inputDeviceId) => set({ inputDeviceId, micError: null }),
      setOutputDevice: (outputDeviceId) => set({ outputDeviceId }),
      setInputGain: (inputGain) =>
        set((state) => (Object.is(state.inputGain, inputGain) ? state : { inputGain })),
      setInputChannel: (inputChannel) => set({ inputChannel }),
      setOutputChannel: (outputChannel) => set({ outputChannel }),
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
        latencyHint: state.latencyHint,
      }),
      // The unmuted pairs are session-only. An early build of issue #422
      // persisted them, so drop any stored copy instead of restoring it.
      merge: (persisted, current) => ({
        ...current,
        ...(persisted as Partial<IOStore>),
        micFeedbackAckedPairs: [],
      }),
    },
  ),
)
