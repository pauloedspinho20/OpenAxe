import { useEffect, useRef } from 'react'

import { hasHardwareGpu } from './gpu'

/**
 * The Cymatics scene as a React backdrop: fills its parent (give the parent
 * `position: relative` or similar) and sits behind it. Calls `onLive(true)`
 * once it is rendering. It stays empty without WebGPU/WebGL2, and on a
 * software renderer (see gpu.ts), where three.js is not even loaded.
 */
export function CymaticsBackdrop({
  className,
  onLive,
}: {
  className?: string
  onLive?: (live: boolean) => void
}) {
  const ref = useRef<HTMLDivElement>(null)
  const onLiveRef = useRef(onLive)
  useEffect(() => {
    onLiveRef.current = onLive
  })

  useEffect(() => {
    const host = ref.current
    if (!host || !hasHardwareGpu()) return
    let stop: (() => void) | null = null
    let unmounted = false
    import('./background')
      .then(({ startHeroBackground }) => startHeroBackground(host))
      .then((dispose) => {
        if (unmounted) return dispose()
        stop = dispose
        onLiveRef.current?.(true)
      })
      .catch((err: unknown) => console.warn('Cymatics backdrop unavailable:', err))
    return () => {
      unmounted = true
      stop?.()
      onLiveRef.current?.(false)
    }
  }, [])

  return <div ref={ref} className={className} aria-hidden="true" />
}
