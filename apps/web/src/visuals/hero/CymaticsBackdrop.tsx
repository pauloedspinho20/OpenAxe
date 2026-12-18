import { useEffect, useRef } from 'react'

/**
 * The Cymatics scene as a React backdrop: fills its parent (give the parent
 * `position: relative` or similar) and sits behind it. Calls `onLive(true)`
 * once it is rendering; on failure (no WebGPU/WebGL2) it stays empty.
 * three.js is only loaded when this mounts.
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
    if (!host) return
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
