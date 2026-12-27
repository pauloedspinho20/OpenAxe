/**
 * Global Mixer store (issues #700, #697): persistent app-level mixing
 * console for Rig, Metronome, Player, Tabs, and Master, with per-bus Cue
 * output port routing (OUT 1..4). Excluded from preset snapshots and rig
 * undo/redo history; hidden in VST3/CLAP/AU plugin shells.
 */
import { create } from 'zustand'
import { persist } from 'zustand/middleware'
import { MAX_RAIL_OUTPUTS } from '../engine/gridConfig'
import { useIOStore } from './ioStore'
import { useTempoStore } from './tempoStore'

export type GlobalMixerChannelKey = 'rig' | 'metronome' | 'player' | 'tabs'

export const GLOBAL_MIXER_CHANNEL_INDEX: Record<GlobalMixerChannelKey, number> = {
  rig: 0,
  metronome: 1,
  player: 2,
  tabs: 3,
}

export const GLOBAL_MIXER_CHANNELS: readonly GlobalMixerChannelKey[] = [
  'rig',
  'metronome',
  'player',
  'tabs',
]

export interface GlobalMixerChannelState {
  /** Linear gain 0.0..1.5 (1.0 = 0.0 dB unity). */
  level: number
  /** Stereo balance/pan -1.0 (L100) .. 0.0 (C) .. +1.0 (R100). */
  pan: number
  mute: boolean
  solo: boolean
  /** Destination logical rail output port 0..3 (OUT 1..4) for Cue/IEM routing. */
  outputPort: number
}

export interface GlobalMixerState {
  /** Ephemeral UI open state (not persisted). */
  isOpen: boolean
  channels: Record<GlobalMixerChannelKey, GlobalMixerChannelState>
  master: {
    level: number
    mute: boolean
    /** True-peak limiter at -1 dB on every output (issue #723). */
    limiter: boolean
  }
}

export interface GlobalMixerActions {
  open: () => void
  close: () => void
  toggle: () => void
  setChannelLevel: (channel: GlobalMixerChannelKey, level: number) => void
  setChannelPan: (channel: GlobalMixerChannelKey, pan: number) => void
  setChannelMute: (channel: GlobalMixerChannelKey, mute: boolean) => void
  setChannelSolo: (channel: GlobalMixerChannelKey, solo: boolean) => void
  setChannelOutputPort: (channel: GlobalMixerChannelKey, port: number) => void
  setMasterLevel: (level: number) => void
  setMasterMute: (mute: boolean) => void
  setLimiter: (limiter: boolean) => void
  reset: () => void
}

const DEFAULT_MASTER: GlobalMixerState['master'] = { level: 1, mute: false, limiter: false }

type GlobalMixerStore = GlobalMixerState & GlobalMixerActions

const DEFAULT_CHANNEL: GlobalMixerChannelState = {
  level: 1,
  pan: 0,
  mute: false,
  solo: false,
  outputPort: 0,
}

function createDefaultChannels(): Record<GlobalMixerChannelKey, GlobalMixerChannelState> {
  return {
    rig: { ...DEFAULT_CHANNEL },
    // The metronome fader and the tempo menu's volume are one value (see below).
    metronome: {
      ...DEFAULT_CHANNEL,
      level: useTempoStore.getInitialState().metronomeVolume,
    },
    player: { ...DEFAULT_CHANNEL },
    tabs: { ...DEFAULT_CHANNEL },
  }
}

const clamp = (v: number, lo: number, hi: number, fallback: number): number =>
  Number.isFinite(v) ? Math.min(hi, Math.max(lo, v)) : fallback

export const useGlobalMixerStore = create<GlobalMixerStore>()(
  persist(
    (set) => ({
      isOpen: false,
      channels: createDefaultChannels(),
      master: DEFAULT_MASTER,

      open: () => set({ isOpen: true }),
      close: () => set({ isOpen: false }),
      toggle: () => set((s) => ({ isOpen: !s.isOpen })),

      setChannelLevel: (channel, level) =>
        set((s) => ({
          channels: {
            ...s.channels,
            [channel]: { ...s.channels[channel], level: clamp(level, 0, 1.5, 1) },
          },
        })),

      setChannelPan: (channel, pan) =>
        set((s) => ({
          channels: {
            ...s.channels,
            [channel]: { ...s.channels[channel], pan: clamp(pan, -1, 1, 0) },
          },
        })),

      setChannelMute: (channel, mute) =>
        set((s) => ({
          channels: {
            ...s.channels,
            [channel]: { ...s.channels[channel], mute },
          },
        })),

      setChannelSolo: (channel, solo) =>
        set((s) => ({
          channels: {
            ...s.channels,
            [channel]: { ...s.channels[channel], solo },
          },
        })),

      setChannelOutputPort: (channel, port) =>
        set((s) => ({
          channels: {
            ...s.channels,
            [channel]: {
              ...s.channels[channel],
              outputPort: Math.round(clamp(port, 0, MAX_RAIL_OUTPUTS - 1, 0)),
            },
          },
        })),

      setMasterLevel: (level) =>
        set((s) => ({ master: { ...s.master, level: clamp(level, 0, 1.5, 1) } })),

      setMasterMute: (mute) => set((s) => ({ master: { ...s.master, mute } })),

      setLimiter: (limiter) => set((s) => ({ master: { ...s.master, limiter } })),

      reset: () =>
        set({
          channels: createDefaultChannels(),
          master: DEFAULT_MASTER,
        }),
    }),
    {
      name: 'openaxe:global-mixer',
      partialize: (s) => ({
        channels: s.channels,
        master: s.master,
      }),
      merge: (persisted, current) => {
        const p = (persisted ?? {}) as Partial<GlobalMixerState>
        const defaults = createDefaultChannels()
        const mergedChannels = { ...defaults }
        if (p.channels) {
          for (const key of GLOBAL_MIXER_CHANNELS) {
            const c = p.channels[key]
            if (c) {
              mergedChannels[key] = {
                level: clamp(c.level, 0, 1.5, 1),
                pan: clamp(c.pan, -1, 1, 0),
                mute: Boolean(c.mute),
                solo: Boolean(c.solo),
                outputPort: Math.round(clamp(c.outputPort ?? 0, 0, MAX_RAIL_OUTPUTS - 1, 0)),
              }
            }
          }
        }
        return {
          ...current,
          isOpen: false,
          channels: mergedChannels,
          master: {
            level: clamp(p.master?.level ?? 1, 0, 1.5, 1),
            mute: Boolean(p.master?.mute),
            limiter: Boolean(p.master?.limiter),
          },
        }
      },
    },
  ),
)

// ── Metronome level = tempo menu volume ─────────────────────────────────────
// Both sliders show the same loudness: the core click runs at unity and this
// channel sets its level. The saved tempo volume (0..1) wins on load; above
// unity only the mixer fader has room, and the tempo slider stays at 100%.
function syncMetronomeLevel(volume: number): void {
  const store = useGlobalMixerStore.getState()
  if (Math.min(1, store.channels.metronome.level) !== volume) {
    store.setChannelLevel('metronome', volume)
  }
}
syncMetronomeLevel(useTempoStore.getState().metronomeVolume)
useTempoStore.subscribe((s, prev) => {
  if (s.metronomeVolume !== prev.metronomeVolume) syncMetronomeLevel(s.metronomeVolume)
})
useGlobalMixerStore.subscribe((s, prev) => {
  const level = s.channels.metronome.level
  if (level !== prev.channels.metronome.level) {
    useTempoStore.getState().setMetronomeVolume(Math.min(1, level))
  }
})

// ── Cue buses follow the existing outputs ───────────────────────────────────
// A bus left on a removed OUT would play into nothing, so send it to OUT 1.
function dropMissingOutputPorts(): void {
  const ports = new Set(useIOStore.getState().railOutputs.map((p) => p.port))
  const store = useGlobalMixerStore.getState()
  for (const key of GLOBAL_MIXER_CHANNELS) {
    if (!ports.has(store.channels[key].outputPort)) store.setChannelOutputPort(key, 0)
  }
}
dropMissingOutputPorts()
useIOStore.subscribe((s, prev) => {
  if (s.railOutputs !== prev.railOutputs) dropMissingOutputPorts()
})

/**
 * What the PLAYER channel does to audio that never enters the engine (a YouTube
 * iframe): level and master as a 0..1 volume, 0 when muted or another is soloed.
 */
export function playerEmbedGain(s: Pick<GlobalMixerState, 'channels' | 'master'>): number {
  const { player } = s.channels
  const soloed = GLOBAL_MIXER_CHANNELS.some((key) => s.channels[key].solo)
  if (s.master.mute || player.mute || (soloed && !player.solo)) return 0
  return Math.min(1, player.level * s.master.level)
}

/** True when any channel is muted/soloed or Master is muted — drives the header status cue. */
export function hasGlobalMixerAlert(state: Pick<GlobalMixerState, 'channels' | 'master'>): boolean {
  if (state.master.mute) return true
  return GLOBAL_MIXER_CHANNELS.some((k) => state.channels[k].mute || state.channels[k].solo)
}
