import { useEffect, useReducer, useState, type ComponentType } from 'react'
import { toast } from '@openaxe/ui'

export interface OnDemandProps {
  /** Whether it is wanted now. It loads the first time, then stays mounted. */
  when: boolean
  /** Undo the opening: the code could not be loaded, e.g. with no connection. */
  onLoadError: () => void
}

export type OnDemandComponent<P> = ComponentType<P & OnDemandProps> & {
  /** Fetch the code ahead of time. A failure is left for the next opening to report. */
  preload: () => void
}

/**
 * A part of the app whose code loads when it is first opened, to keep it out of startup.
 * Unlike `React.lazy`, a failed download shows a message and can be tried again, instead
 * of replacing the whole app (and a playing rig) with the error screen.
 */
export function onDemand<P extends object>(
  name: string,
  load: () => Promise<ComponentType<P>>,
): OnDemandComponent<P> {
  let Loaded: ComponentType<P> | null = null
  let loading: Promise<void> | null = null

  const start = (): Promise<void> => {
    loading ??= load().then(
      (component) => {
        Loaded = component
      },
      (error: unknown) => {
        loading = null
        throw error
      },
    )
    return loading
  }

  function OnDemand({ when, onLoadError, ...props }: P & OnDemandProps) {
    const [wanted, setWanted] = useState(when)
    if (when && !wanted) setWanted(true)
    const [, rerender] = useReducer((n: number) => n + 1, 0)

    useEffect(() => {
      if (!when || Loaded) return
      let current = true
      start().then(
        () => {
          if (current) rerender()
        },
        (error: unknown) => {
          console.warn(`[onDemand] ${name} did not load`, error)
          if (!current) return
          toast.error(`${name} could not be loaded`, {
            description: 'Check your connection and open it again.',
          })
          onLoadError()
        },
      )
      return () => {
        current = false
      }
      // onLoadError is a new function on every render of the caller.
      // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [when])

    if (!wanted || !Loaded) return null
    return <Loaded {...(props as unknown as P)} />
  }

  OnDemand.displayName = `OnDemand(${name})`
  return Object.assign(OnDemand, { preload: () => void start().catch(() => {}) })
}
