import { useEffect } from 'react'
import { getShellKind } from '../native/openaxe'
import { useIOStore } from '../state/ioStore'
import {
  GLOBAL_MIXER_CHANNEL_INDEX,
  GLOBAL_MIXER_CHANNELS,
  useGlobalMixerStore,
  type GlobalMixerState,
} from '../state/globalMixerStore'
import { channelModeToHwCode } from '../state/channelRouting'
import { isMicFeedbackMuted } from '../audio/micFeedbackGuard'
import { MAX_RAIL_INPUTS, MAX_RAIL_OUTPUTS } from '../engine/gridConfig'

export interface GlobalMixerAndRailTarget {
  setRailInputConfig?: (port: number, hwCode: number, trim: number, muted: boolean) => void
  setRailOutputConfig?: (
    port: number,
    hwCode: number,
    level: number,
    muted: boolean,
    lowLatency: boolean,
  ) => void
  setRailLiveState?: (auditionPort: number, liveMuted: boolean, tunerPort: number) => void
  setGlobalMixerChannelLevel?: (channel: number, level: number) => void
  setGlobalMixerChannelPan?: (channel: number, pan: number) => void
  setGlobalMixerChannelMute?: (channel: number, muted: boolean) => void
  setGlobalMixerChannelSolo?: (channel: number, solo: boolean) => void
  setGlobalMixerChannelOutputPort?: (channel: number, port: number) => void
  setGlobalMixerMasterLevel?: (level: number) => void
  setGlobalMixerMasterMute?: (muted: boolean) => void
  setGlobalMixerLimiter?: (enabled: boolean) => void
}

/**
 * Keeps the live C++ core (WASM worklet or Desktop miniaudio) synchronized with
 * multi-I/O rail port configs (#697) and the Global Mixer store (#700).
 * Completely inactive in VST3/CLAP/AU plugin shells.
 */
export function useGlobalMixerSync(rig: GlobalMixerAndRailTarget | null, diPlaying = false): void {
  const isPluginShell = getShellKind() === 'plugin'
  const tunerInputPort = useIOStore((s) => s.tunerInputPort)
  const micMuted = useIOStore(isMicFeedbackMuted)

  // Push logical rail I/O configs (ports 0..3) to core. Like the mixer below, this
  // subscribes to the store and sends only what changed: IN 1's trim is part of
  // railInputs, so the Trim knob changes them on every tick of a drag.
  useEffect(() => {
    if (!rig || isPluginShell) return
    const sent = new Map<string, string>()
    const send = <Config extends [hwCode: number, gain: number, ...switches: boolean[]]>(
      set: ((port: number, ...config: Config) => void) | undefined,
      name: string,
      port: number,
      config: Config,
    ) => {
      const key = `${name}${port}`
      const value = config.join()
      if (!set || sent.get(key) === value) return
      sent.set(key, value)
      set.call(rig, port, ...config)
    }
    const push = ({ railInputs, railOutputs }: ReturnType<typeof useIOStore.getState>) => {
      for (let port = 0; port < MAX_RAIL_INPUTS; port++) {
        const cfg = railInputs.find((p) => p.port === port)
        // Port 0 uses the shell's primary input routing (hwCode 0) so
        // browser/desktop inputGain + inputChannel stay authoritative on IN 1
        // while extra ports IN 2..4 read directly from hardware.in.
        const primary = !cfg || port === 0
        send(rig.setRailInputConfig, 'in', port, [
          primary ? 0 : channelModeToHwCode(cfg.channel),
          primary ? 1 : cfg.trim,
          cfg?.muted ?? false,
        ])
      }
      for (let port = 0; port < MAX_RAIL_OUTPUTS; port++) {
        const cfg = railOutputs.find((p) => p.port === port)
        send(rig.setRailOutputConfig, 'out', port, [
          !cfg || port === 0 ? 0 : channelModeToHwCode(cfg.channel),
          cfg?.level ?? 1,
          cfg?.muted ?? false,
          cfg?.lowLatency ?? false,
        ])
      }
    }
    push(useIOStore.getState())
    return useIOStore.subscribe((s, prev) => {
      if (s.railInputs !== prev.railInputs || s.railOutputs !== prev.railOutputs) push(s)
    })
  }, [rig, isPluginShell])

  // DI takes and the built-in mic guard. IN 2-4 read the interface directly, past
  // the input trim that mutes IN 1, so the core has to silence them itself.
  useEffect(() => {
    if (!rig || isPluginShell) return
    rig.setRailLiveState?.(diPlaying ? tunerInputPort : -1, micMuted, tunerInputPort)
  }, [rig, isPluginShell, diPlaying, tunerInputPort, micMuted])

  // Push the mixer to the core. This subscribes to the store directly, and sends
  // only what changed: a fader drag must not re-render the app that hosts this
  // hook, or resend every channel on each tick.
  useEffect(() => {
    if (!rig || isPluginShell) return
    const push = (s: GlobalMixerState, prev: GlobalMixerState | null) => {
      for (const key of GLOBAL_MIXER_CHANNELS) {
        const idx = GLOBAL_MIXER_CHANNEL_INDEX[key]
        const ch = s.channels[key]
        const was = prev?.channels[key]
        if (ch === was) continue
        if (ch.level !== was?.level) rig.setGlobalMixerChannelLevel?.(idx, ch.level)
        if (ch.pan !== was?.pan) rig.setGlobalMixerChannelPan?.(idx, ch.pan)
        if (ch.mute !== was?.mute) rig.setGlobalMixerChannelMute?.(idx, ch.mute)
        if (ch.solo !== was?.solo) rig.setGlobalMixerChannelSolo?.(idx, ch.solo)
        if (ch.outputPort !== was?.outputPort) {
          rig.setGlobalMixerChannelOutputPort?.(idx, ch.outputPort)
        }
      }
      if (s.master.level !== prev?.master.level) rig.setGlobalMixerMasterLevel?.(s.master.level)
      if (s.master.mute !== prev?.master.mute) rig.setGlobalMixerMasterMute?.(s.master.mute)
      if (s.master.limiter !== prev?.master.limiter) rig.setGlobalMixerLimiter?.(s.master.limiter)
    }
    push(useGlobalMixerStore.getState(), null)
    return useGlobalMixerStore.subscribe(push)
  }, [rig, isPluginShell])
}
