/**
 * Notes played into THEORY's Listen mode (issue #522): note-ons from a MIDI
 * keyboard, and the guitar through the tuner's pitch detection (the input
 * analyser the tabs' Listen mode uses). Each played note is reported once.
 */
import { useEffect, useRef } from 'react'

import { onMidiNote } from '../../midi/midiAccess'
import { useMidiStore } from '../../state/midiStore'
import { detectPitch } from '../../tuner/pitchDetect'
import { useMediaStore } from '../mediaStore'
import { midiFromFrequency, StepDetector } from '../tabs/stepEntry'

export type ListenSource = 'midi' | 'guitar'

/** Which inputs Listen mode can hear right now. */
export function listenSources(): ListenSource[] {
  const out: ListenSource[] = []
  if (useMidiStore.getState().permission === 'granted') out.push('midi')
  if (useMediaStore.getState().inputAnalyser) out.push('guitar')
  return out
}

export function useListenInput(
  on: boolean,
  onNote: (pitch: number, source: ListenSource) => void,
): void {
  const handler = useRef(onNote)
  useEffect(() => {
    handler.current = onNote
  })
  // Powering on after Listen started brings the guitar in.
  const analyser = useMediaStore((s) => s.inputAnalyser)

  useEffect(() => {
    if (!on) return
    // While listening, played notes are the exercise: no rig mapping fires for them.
    const offMidi = onMidiNote((note, velocity) => {
      if (velocity > 0) handler.current(note, 'midi')
      return true
    })
    let timer: ReturnType<typeof setInterval> | undefined
    if (analyser) {
      const detector = new StepDetector(90)
      const buffer = new Float32Array(analyser.fftSize) as Float32Array<ArrayBuffer>
      timer = setInterval(() => {
        analyser.getFloatTimeDomainData(buffer)
        const pitch = detectPitch(buffer, analyser.context.sampleRate)
        const note = pitch && pitch.clarity > 0.9 ? midiFromFrequency(pitch.frequency) : null
        const played = detector.feed(note, performance.now())
        if (played !== null) handler.current(played, 'guitar')
      }, 25)
    }
    return () => {
      offMidi()
      if (timer) clearInterval(timer)
    }
  }, [on, analyser])
}
