import { useEffect } from 'react'
import { getShellKind } from '../native/openaxe'
import { useIOStore } from '../state/ioStore'
import {
  GLOBAL_MIXER_CHANNEL_INDEX,
  GLOBAL_MIXER_CHANNELS,
  useGlobalMixerStore,
} from '../state/globalMixerStore'
import { channelModeToHwCode } from '../state/channelRouting'
import { MAX_RAIL_INPUTS, MAX_RAIL_OUTPUTS } from '../engine/gridConfig'

export interface GlobalMixerAndRailTarget {
  setRailInputConfig?: (port: number, hwCode: number, trim: number, muted: boolean) => void
  setRailOutputConfig?: (port: number, hwCode: number, level: number, muted: boolean) => void
  setGlobalMixerChannelLevel?: (channel: number, level: number) => void
  setGlobalMixerChannelPan?: (channel: number, pan: number) => void
  setGlobalMixerChannelMute?: (channel: number, muted: boolean) => void
  setGlobalMixerChannelSolo?: (channel: number, solo: boolean) => void
  setGlobalMixerChannelOutputPort?: (channel: number, port: number) => void
  setGlobalMixerMasterLevel?: (level: number) => void
  setGlobalMixerMasterMute?: (muted: boolean) => void
}

/**
 * Keeps the live C++ core (WASM worklet or Desktop miniaudio) synchronized with
 * multi-I/O rail port configs (#697) and the Global Mixer store (#700).
 * Completely inactive in VST3/CLAP/AU plugin shells.
 */
export function useGlobalMixerSync(rig: GlobalMixerAndRailTarget | null): void {
  const isPluginShell = getShellKind() === 'plugin'
  const railInputs = useIOStore((s) => s.railInputs)
  const railOutputs = useIOStore((s) => s.railOutputs)
  const channels = useGlobalMixerStore((s) => s.channels)
  const master = useGlobalMixerStore((s) => s.master)

  // Push logical rail I/O configs (ports 0..3) to core.
  useEffect(() => {
    if (!rig || isPluginShell) return
    if (rig.setRailInputConfig) {
      const byPort = new Map(railInputs.map((p) => [p.port, p]))
      for (let port = 0; port < MAX_RAIL_INPUTS; port++) {
        const cfg = byPort.get(port)
        if (!cfg) {
          rig.setRailInputConfig(port, 0, 1, false)
        } else {
          // Port 0 uses the shell's primary input routing (hwCode 0) so
          // browser/desktop inputGain + inputChannel stay authoritative on IN 1
          // while extra ports IN 2..4 read directly from hardware.in.
          const hwCode = port === 0 ? 0 : channelModeToHwCode(cfg.channel)
          const trim = port === 0 ? 1 : cfg.trim
          rig.setRailInputConfig(port, hwCode, trim, cfg.muted)
        }
      }
    }
    if (rig.setRailOutputConfig) {
      const byPort = new Map(railOutputs.map((p) => [p.port, p]))
      for (let port = 0; port < MAX_RAIL_OUTPUTS; port++) {
        const cfg = byPort.get(port)
        if (!cfg) {
          rig.setRailOutputConfig(port, 0, 1, false)
        } else {
          const hwCode = port === 0 ? 0 : channelModeToHwCode(cfg.channel)
          rig.setRailOutputConfig(port, hwCode, cfg.level, cfg.muted)
        }
      }
    }
  }, [rig, isPluginShell, railInputs, railOutputs])

  // Push Global Mixer channels + master to core.
  useEffect(() => {
    if (!rig || isPluginShell) return
    for (const key of GLOBAL_MIXER_CHANNELS) {
      const idx = GLOBAL_MIXER_CHANNEL_INDEX[key]
      const ch = channels[key]
      rig.setGlobalMixerChannelLevel?.(idx, ch.level)
      rig.setGlobalMixerChannelPan?.(idx, ch.pan)
      rig.setGlobalMixerChannelMute?.(idx, ch.mute)
      rig.setGlobalMixerChannelSolo?.(idx, ch.solo)
      rig.setGlobalMixerChannelOutputPort?.(idx, ch.outputPort)
    }
    rig.setGlobalMixerMasterLevel?.(master.level)
    rig.setGlobalMixerMasterMute?.(master.mute)
  }, [rig, isPluginShell, channels, master])
}
