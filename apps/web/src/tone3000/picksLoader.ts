/**
 * Live loader for the curated "Picked by OpenAxe" shelves (issue #535).
 *
 * Compliance with TONE3000's API terms:
 *  - Results live in a module-level in-memory Map only - never IndexedDB,
 *    localStorage or disk - and vanish on reload ("do not cache the catalog"
 *    is about persisting/mirroring it; a per-session memo avoids re-hitting
 *    a 100 req/min API every time the dialog reopens).
 *  - Requests are serialized with a small gap so opening the dialog costs a
 *    handful of calls, well under the rate limit.
 *  - Failures are never memoized, so a transient error or a sign-in retries.
 */
import { apiGetTone, apiSearchTones } from './client'
import { PICKS, SHELF_PAGE_SIZE } from './picks'
import type { Gear, Tone } from './types'

/** Pause between calls (ms). 10 calls ≈ 2.5s, far below 100 req/min. */
const REQUEST_GAP_MS = 250

const cache = new Map<string, Promise<Tone[]>>()
let tail: Promise<unknown> = Promise.resolve()
let gap = REQUEST_GAP_MS

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms))

function schedule<T>(fn: () => Promise<T>): Promise<T> {
  const run = tail.then(fn)
  tail = run.then(
    () => sleep(gap),
    () => sleep(gap),
  )
  return run
}

function memo(key: string, fn: () => Promise<Tone[]>): Promise<Tone[]> {
  const hit = cache.get(key)
  if (hit) return hit
  const p = schedule(fn)
  cache.set(key, p)
  p.catch(() => cache.delete(key))
  return p
}

/** Top tones of one creator for a gear, most downloaded first. */
export function loadCreatorShelf(username: string, gear: Gear): Promise<Tone[]> {
  return memo(`creator:${gear}:${username}`, async () => {
    const res = await apiSearchTones({
      creators: [username],
      gears: [gear],
      sort: 'downloads-all-time',
      pageSize: SHELF_PAGE_SIZE,
      // Cab IRs carry no NAM architecture.
      ...(gear === 'cab' ? {} : { architecture: 2 as const }),
    })
    return res.data
  })
}

/** Tones of an in-flight pinned load so far, and who wants to hear about more. */
const pinnedPartial = new Map<Gear, Tone[]>()
const pinnedListeners = new Map<Gear, Set<(tones: Tone[]) => void>>()

/**
 * The pinned tones for a gear. A deleted/private tone (404/403) or one whose
 * gear no longer matches is dropped silently; any other error rejects so the
 * caller can retry.
 *
 * `onProgress` gets the tones fetched so far each time one arrives (also when
 * joining a load already in flight), so the shelf can show each card as soon
 * as its own data is in instead of waiting for the whole shelf.
 */
export function loadPinnedShelf(gear: Gear, onProgress?: (tones: Tone[]) => void): Promise<Tone[]> {
  const key = `pinned:${gear}`
  // A partial list exists exactly while a load is queued or running.
  if (!cache.has(key)) pinnedPartial.set(gear, [])
  const partial = pinnedPartial.get(gear)
  if (onProgress && partial) {
    let set = pinnedListeners.get(gear)
    if (!set) pinnedListeners.set(gear, (set = new Set()))
    set.add(onProgress)
    if (partial.length) onProgress([...partial])
  }
  return memo(key, async () => {
    const tones = pinnedPartial.get(gear) ?? []
    try {
      for (const id of PICKS[gear].tones) {
        try {
          const tone = await apiGetTone(id)
          if (tone.gear === gear) {
            tones.push(tone)
            pinnedListeners.get(gear)?.forEach((cb) => cb([...tones]))
          }
        } catch (err) {
          const message = err instanceof Error ? err.message : String(err)
          if (/^API (403|404)\b/.test(message)) continue
          throw err
        }
        await sleep(gap)
      }
      return [...tones]
    } finally {
      pinnedPartial.delete(gear)
      pinnedListeners.delete(gear)
    }
  })
}

/** Test hooks. */
export function __resetPicksLoader(requestGapMs = REQUEST_GAP_MS): void {
  cache.clear()
  pinnedPartial.clear()
  pinnedListeners.clear()
  tail = Promise.resolve()
  gap = requestGapMs
}
