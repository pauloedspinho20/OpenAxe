/**
 * LEARN sub-views (issue #519): TABS (scores), PLAYER (backing tracks) and
 * THEORY (chords and scales). Pure helpers; MediaCenter owns the state.
 */
import type { MediaKind } from './mediaDb'

export type LearnSubview = 'tabs' | 'player' | 'theory'

export const LEARN_SUBVIEWS: readonly { value: LearnSubview; label: string }[] = [
  { value: 'tabs', label: 'Tabs' },
  { value: 'player', label: 'Player' },
  { value: 'theory', label: 'Theory' },
]

const STORAGE_KEY = 'openaxe:learn:subview'

/** Library tag carried by items the THEORY view generates. */
export const THEORY_TAG = 'theory'

export function isLearnSubview(v: unknown): v is LearnSubview {
  return v === 'tabs' || v === 'player' || v === 'theory'
}

export function loadSubview(): LearnSubview {
  try {
    const v = typeof localStorage === 'undefined' ? null : localStorage.getItem(STORAGE_KEY)
    return isLearnSubview(v) ? v : 'tabs'
  } catch {
    return 'tabs'
  }
}

export function saveSubview(v: LearnSubview): void {
  try {
    localStorage.setItem(STORAGE_KEY, v)
  } catch {
    // Private mode / quota: the choice just doesn't persist.
  }
}

/** The media kind a sub-view plays; THEORY generates scores. */
export function kindForSubview(v: LearnSubview): MediaKind {
  return v === 'player' ? 'audio' : 'score'
}

/** The sub-view that shows an item of this kind. */
export function subviewForKind(kind: MediaKind): LearnSubview {
  return kind === 'audio' ? 'player' : 'tabs'
}
