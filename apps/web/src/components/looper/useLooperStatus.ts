import { useCallback, useSyncExternalStore } from 'react'
import type { LooperRig, LooperStatus } from '../../engine/looper'

const POLL_MS = 50

interface Watch {
  status: LooperStatus | null
  listeners: Set<() => void>
}
/** One poll per rig, however many places show the Looper. */
const watches = new WeakMap<LooperRig, Watch>()

function watch(rig: LooperRig, listener: () => void): () => void {
  let entry = watches.get(rig)
  if (!entry) {
    entry = { status: null, listeners: new Set() }
    watches.set(rig, entry)
  }
  const { listeners } = entry
  const current = entry
  const idle = listeners.size === 0
  listeners.add(listener)
  if (idle) {
    // Chained rather than setInterval, so a slow reply never stacks requests.
    const poll = async () => {
      const status = await rig.getLooperStatus().catch(() => null)
      if (watches.get(rig) !== current) return
      if (JSON.stringify(status) !== JSON.stringify(current.status)) {
        current.status = status
        for (const notify of listeners) notify()
      }
      setTimeout(() => void poll(), POLL_MS)
    }
    void poll()
  }
  return () => {
    listeners.delete(listener)
    if (listeners.size === 0) watches.delete(rig)
  }
}

/** Something read from the Looper's status; renders again only when that changes. */
export function useLooperValue<T>(
  rig: LooperRig | null,
  read: (status: LooperStatus | null) => T,
): T {
  const subscribe = useCallback(
    (listener: () => void) => (rig ? watch(rig, listener) : () => {}),
    [rig],
  )
  return useSyncExternalStore(subscribe, () => read((rig && watches.get(rig)?.status) ?? null))
}

const whole = (status: LooperStatus | null) => status

/** The Looper's state, live. Null while the audio is off or the rig has no Looper. */
export function useLooperStatus(rig: LooperRig | null): LooperStatus | null {
  return useLooperValue(rig, whole)
}
