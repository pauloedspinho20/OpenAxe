import { useEffect, useRef, type RefObject } from 'react'
import { onFrame } from '../../../hooks/frameLoop'

/** The slice of a rig the editor needs (GraphRig on the web, NativeGraphRig on desktop and in the plugin). */
export interface FmRig {
  getFmOperatorLevels(blockId: string): Promise<number[] | null>
  setFmSolo(blockId: string, op: number): void
}

/**
 * How loud each operator is right now, 0..1, for drawing on every frame. Asks
 * again only once the last answer is in, and not at all while inactive.
 */
export function useFmLevels(
  active: boolean,
  blockId: string | null,
  rig: FmRig | null,
  draw: (levels: readonly number[]) => void,
): void {
  const drawRef: RefObject<typeof draw> = useRef(draw)
  drawRef.current = draw
  useEffect(() => {
    if (!active || !blockId || !rig) return
    let waiting = false
    let stopped = false
    const stop = onFrame(() => {
      if (waiting) return
      waiting = true
      void rig
        .getFmOperatorLevels(blockId)
        .catch(() => null)
        .then((levels) => {
          waiting = false
          if (!stopped) drawRef.current(levels ?? [])
        })
    })
    return () => {
      stopped = true
      stop()
    }
  }, [active, blockId, rig])
}

/** Plays operator `op` (0..5) alone for as long as this is mounted; -1 plays them all. */
export function useFmSolo(blockId: string | null, rig: FmRig | null, op: number): void {
  useEffect(() => {
    if (!blockId || !rig || op < 0) return
    const end = () => rig.setFmSolo(blockId, -1)
    rig.setFmSolo(blockId, op)
    // A plugin window closes without unmounting anything, and the sound goes on.
    window.addEventListener('pagehide', end)
    return () => {
      window.removeEventListener('pagehide', end)
      end()
    }
  }, [blockId, rig, op])
}
