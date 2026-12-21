import type { MediaKind } from './mediaDb'

export type MediaViewId = 'theory' | 'tabs' | 'player'

/** Library tag carried by items the THEORY view generates. */
export const THEORY_TAG = 'theory'

/** Library tag carried by built-in factory exercises. */
export const FACTORY_TAG = 'factory'

export function isMediaView(v: string): v is MediaViewId {
  return v === 'theory' || v === 'tabs' || v === 'player'
}

/** The media kind a media view plays; THEORY generates scores. */
export function kindForMediaView(v: MediaViewId): MediaKind {
  return v === 'player' ? 'audio' : 'score'
}

/** The media view that shows an item of this kind. */
export function mediaViewForKind(kind: MediaKind): MediaViewId {
  return kind === 'audio' ? 'player' : 'tabs'
}

const LAST_OPENED_KEY = 'openaxe:media-last-opened'

/** The item last opened for each media kind, persisted so a reload resumes it. */
export function readLastOpened(kind: MediaKind): string | null {
  try {
    const raw = localStorage.getItem(LAST_OPENED_KEY)
    const ids = raw ? (JSON.parse(raw) as Partial<Record<MediaKind, string>>) : {}
    return typeof ids[kind] === 'string' ? ids[kind] : null
  } catch {
    return null
  }
}

export function writeLastOpened(kind: MediaKind, id: string): void {
  try {
    const raw = localStorage.getItem(LAST_OPENED_KEY)
    const ids = raw ? (JSON.parse(raw) as Partial<Record<MediaKind, string>>) : {}
    if (ids[kind] === id) return
    localStorage.setItem(LAST_OPENED_KEY, JSON.stringify({ ...ids, [kind]: id }))
  } catch {
    // Storage full or unavailable: resuming the first item is a fine fallback.
  }
}

/**
 * What a media view opens when it would otherwise show its empty screen: the
 * first preferred id that still exists with the view's kind, else the first
 * item of that kind in library order (`sorted` is already library-sorted).
 */
export function pickResumeItem<T extends { id: string; kind: MediaKind }>(
  sorted: readonly T[],
  kind: MediaKind,
  preferred: readonly (string | null | undefined)[],
): T | null {
  for (const id of preferred) {
    const hit = id ? sorted.find((i) => i.id === id && i.kind === kind) : undefined
    if (hit) return hit
  }
  return sorted.find((i) => i.kind === kind) ?? null
}
