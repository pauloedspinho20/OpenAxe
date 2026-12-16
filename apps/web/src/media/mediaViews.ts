import type { MediaKind } from './mediaDb'

export type MediaViewId = 'theory' | 'tabs' | 'player'

/** Library tag carried by items the THEORY view generates. */
export const THEORY_TAG = 'theory'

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
