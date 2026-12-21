import { useEffect, useRef } from 'react'
import { Metronome } from '../audio/metronome'
import { getShellKind } from '../native/openaxe'
import { useTempoStore } from '../state/tempoStore'

export interface CoreMetronomeTarget {
  setMetronomeEnabled?: (enabled: boolean) => void
  setMetronomeBpm?: (bpm: number) => void
  setMetronomeTimeSignature?: (numerator: number, denominator: number) => void
  setMetronomeVolume?: (volume: number) => void
}

/**
 * Drives the core C++ OpenAxeMetronome when an audio rig is active (Web WASM
 * worklet or Desktop miniaudio) so clicks route through OpenAxeGlobalMixer
 * with cue routing and true master metering (#700, #701 M2). Falls back to the
 * lightweight Web Audio click scheduler only when the engine is not yet powered
 * on. Inactive in VST3/CLAP/AU plugin shells.
 */
export function useMetronome(rig?: CoreMetronomeTarget | null): void {
  const isPluginShell = getShellKind() === 'plugin'
  const metronomeOn = useTempoStore((s) => s.metronomeOn)
  const bpm = useTempoStore((s) => s.bpm)
  const numerator = useTempoStore((s) => s.timeSignatureNumerator)
  const denominator = useTempoStore((s) => s.timeSignatureDenominator)
  const volume = useTempoStore((s) => s.metronomeVolume)
  const fallbackRef = useRef<Metronome | null>(null)

  const hasCoreMetronome = Boolean(!isPluginShell && rig?.setMetronomeEnabled)

  // Keep fallback Web Audio metronome alive only for pre-power-on browser use.
  useEffect(() => {
    if (isPluginShell) return
    const metronome = new Metronome({
      getBpm: () => useTempoStore.getState().bpm,
      getVolume: () => useTempoStore.getState().metronomeVolume,
      getBeatsPerBar: () => useTempoStore.getState().timeSignatureNumerator,
      getBeatUnit: () => useTempoStore.getState().timeSignatureDenominator,
    })
    fallbackRef.current = metronome
    return () => {
      metronome.dispose()
      fallbackRef.current = null
    }
  }, [isPluginShell])

  // Sync to core metronome when available, else drive Web Audio fallback.
  useEffect(() => {
    if (isPluginShell) return
    if (hasCoreMetronome && rig) {
      fallbackRef.current?.stop()
      rig.setMetronomeBpm?.(bpm)
      rig.setMetronomeTimeSignature?.(numerator, denominator)
      // Global Mixer owns the Metronome bus level when core metronome is active,
      // avoiding two competing volume sliders (#700).
      rig.setMetronomeVolume?.(1)
      rig.setMetronomeEnabled?.(metronomeOn)
      return
    }
    const fallback = fallbackRef.current
    if (!fallback) return
    if (metronomeOn) fallback.start()
    else fallback.stop()
  }, [isPluginShell, hasCoreMetronome, rig, metronomeOn, bpm, numerator, denominator, volume])
}
