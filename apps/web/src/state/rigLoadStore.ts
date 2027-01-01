import { create } from 'zustand'

/**
 * How many rig loads are under way. The grid hides the outgoing blocks while there are any
 * (see components/grid/useGridLoading.ts). Undo and redo also rebuild the rig at times, but
 * are edits to the one on screen, so they are not counted.
 */
export const useRigLoadStore = create<{ loads: number }>()(() => ({ loads: 0 }))

/** Count a load from now until it settles. */
export async function trackRigLoad<T>(load: Promise<T>): Promise<T> {
  useRigLoadStore.setState((s) => ({ loads: s.loads + 1 }))
  try {
    return await load
  } finally {
    useRigLoadStore.setState((s) => ({ loads: s.loads - 1 }))
  }
}
