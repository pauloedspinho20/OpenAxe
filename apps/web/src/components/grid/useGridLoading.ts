import { useEffect, useState } from 'react'
import { placementMark } from '../../state/placedBlocks'
import { useRigLoadStore } from '../../state/rigLoadStore'

/** A load quicker than this goes straight to the new rig, without a flash of empty cells. */
export const LOADING_DELAY_MS = 120

/**
 * Whether the grid should show that a rig is loading: null when not, otherwise the placement
 * mark of when the load began. Blocks placed after it belong to the new rig and stay visible.
 *
 * @param restoring The engine is starting or opening its first rig, which shows at once.
 */
export function useGridLoading(restoring: boolean): number | null {
  const loading = useRigLoadStore((s) => s.loads > 0) || restoring
  const [mark, setMark] = useState<number | null>(null)
  if (loading !== (mark !== null)) setMark(loading ? placementMark() : null)

  const [waited, setWaited] = useState(false)
  useEffect(() => {
    if (!loading) return
    const timer = window.setTimeout(() => setWaited(true), LOADING_DELAY_MS)
    return () => {
      window.clearTimeout(timer)
      setWaited(false)
    }
  }, [loading])

  return loading && (waited || restoring) ? mark : null
}
