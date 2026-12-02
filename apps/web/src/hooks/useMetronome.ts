import { useEffect, useRef } from 'react'
import { Metronome } from '../audio/metronome'
import { useTempoStore } from '../state/tempoStore'

/**
 * Owns the shared `Metronome` audio scheduler at app root so opening or
 * closing transient tempo controls (e.g. inside the mobile tools sheet) never
 * interrupts an active click track.
 */
export function useMetronome(): void {
  const metronomeOn = useTempoStore((s) => s.metronomeOn)
  const metronomeRef = useRef<Metronome | null>(null)

  useEffect(() => {
    const metronome = new Metronome({
      getBpm: () => useTempoStore.getState().bpm,
      getVolume: () => useTempoStore.getState().metronomeVolume,
      getBeatsPerBar: () => useTempoStore.getState().timeSignatureNumerator,
      getBeatUnit: () => useTempoStore.getState().timeSignatureDenominator,
    })
    metronomeRef.current = metronome
    return () => {
      metronome.dispose()
      metronomeRef.current = null
    }
  }, [])

  useEffect(() => {
    const metronome = metronomeRef.current
    if (!metronome) return
    if (metronomeOn) metronome.start()
    else metronome.stop()
  }, [metronomeOn])
}
