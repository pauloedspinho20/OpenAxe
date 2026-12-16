/**
 * THEORY's Listen mode state (issue #522): runs a `ListenCheck` over the
 * exercise's steps, fed by `useListenInput`, and keeps what the view lights:
 * the note just heard (right or wrong) and the step to play next. A new
 * exercise (`key` changes) starts a new check.
 */
import { useEffect, useReducer, useState } from 'react'

import { ListenCheck, type ListenEvent, type ListenStep } from './listen'
import { listenSources, useListenInput, type ListenSource } from './useListenInput'

export interface Heard {
  pitch: number
  event: ListenEvent
  /** The step the note belonged to, when it was right. */
  stepIds: readonly string[]
  source: ListenSource
}

const make = (steps: readonly ListenStep[] | null) =>
  steps?.length ? new ListenCheck(steps) : null

export function useListen(steps: readonly ListenStep[] | null, key: string) {
  const [on, setOn] = useState(false)
  const [heard, setHeard] = useState<Heard | null>(null)
  const [run, setRun] = useState(() => ({ key, check: make(steps) }))
  const [, redraw] = useReducer((n: number) => n + 1, 0)
  // A different exercise: start over (a reset during render, no extra effect pass).
  if (run.key !== key) {
    setRun({ key, check: make(steps) })
    setHeard(null)
  }
  const restart = () => {
    setRun({ key, check: make(steps) })
    setHeard(null)
  }

  // The heard note fades after a moment, so the next one stands out.
  useEffect(() => {
    if (!heard) return
    const t = window.setTimeout(() => setHeard(null), 600)
    return () => window.clearTimeout(t)
  }, [heard])

  useListenInput(on && !!run.check, (pitch, source) => {
    const c = run.check
    if (!c) return
    const step = c.current
    const event = c.feed(pitch, performance.now())
    if (event === 'ignored') return
    setHeard({ pitch, event, stepIds: event !== 'miss' && step ? step.ids : [], source })
    redraw()
  })

  return {
    on,
    heard,
    check: run.key === key ? run.check : null,
    /** Inputs that can be heard now (MIDI keyboard, guitar). */
    sources: on ? listenSources() : [],
    toggle: () => {
      if (!on) restart()
      setOn(!on)
    },
    stop: () => setOn(false),
    again: restart,
  }
}
