/**
 * Plays audition steps and tracks which of them is sounding, so the neck or
 * keyboard can light the notes in time (issue #519).
 */
import { useCallback, useEffect, useRef, useState } from 'react'

import { useMediaStore } from '../mediaStore'
import { audition, stopAudition, type AuditionStep, type Timbre } from './audition'

/** A step plus the ids (e.g. "string:fret" or a MIDI number) to light while it rings. */
export interface LitStep extends AuditionStep {
  ids: readonly string[]
}

export function useAudition() {
  const [lit, setLit] = useState<ReadonlySet<string>>(new Set())
  const [playing, setPlaying] = useState(false)
  const timers = useRef<number[]>([])

  const clear = useCallback(() => {
    for (const t of timers.current) window.clearTimeout(t)
    timers.current = []
  }, [])

  const stop = useCallback(() => {
    clear()
    stopAudition()
    setLit(new Set())
    setPlaying(false)
  }, [clear])

  const play = useCallback(
    (steps: readonly LitStep[], timbre: Timbre = 'pluck') => {
      clear()
      if (!steps.length || !audition(steps, timbre)) return
      setPlaying(true)
      const on = new Map<string, number>()
      for (const s of steps) {
        timers.current.push(
          window.setTimeout(() => {
            for (const id of s.ids) on.set(id, (on.get(id) ?? 0) + 1)
            setLit(new Set(on.keys()))
          }, s.at * 1000),
          window.setTimeout(
            () => {
              for (const id of s.ids) {
                const n = (on.get(id) ?? 1) - 1
                if (n > 0) on.set(id, n)
                else on.delete(id)
              }
              setLit(new Set(on.keys()))
            },
            (s.at + Math.min(s.length, 0.6)) * 1000,
          ),
        )
      }
      const end = Math.max(...steps.map((s) => s.at + Math.min(s.length, 0.6)))
      timers.current.push(window.setTimeout(() => setPlaying(false), end * 1000 + 50))
    },
    [clear],
  )

  useEffect(() => {
    useMediaStore.getState().setTheoryPlaying(playing)
  }, [playing])

  useEffect(
    () => () => {
      stop()
      useMediaStore.getState().setTheoryPlaying(false)
    },
    [stop],
  )

  return { play, stop, lit, playing }
}
