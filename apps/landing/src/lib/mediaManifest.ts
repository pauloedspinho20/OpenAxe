import rawManifest from '../data/mediaManifest.json'

export type MediaType = 'image' | 'video'
export type CaptureScope = 'page' | 'component' | 'modal'
export type MediaSpotKind = 'markdown' | 'frontmatter' | 'astro-import' | 'data'
export type AppView = 'rig' | 'theory' | 'tabs' | 'player' | 'visuals' | 'capture'

export interface MediaSpotRef {
  file: string
  kind: MediaSpotKind
  section?: string
}

export interface MediaShotEntry {
  id: string
  file: string
  mediaType: MediaType
  scope: CaptureScope
  view: AppView
  group: string
  selector?: string
  padding?: number
  alt: string
  /** For a mockup: the frames, back to front, and the app screen in each. */
  device?: { frame: 'mac' | 'ipad' | 'iphone'; screen: string }[]
  spots: MediaSpotRef[]
}

export interface MediaManifest {
  version: number
  shots: MediaShotEntry[]
}

export const MEDIA_MANIFEST: MediaManifest = rawManifest as MediaManifest

export function findShotById(id: string): MediaShotEntry | undefined {
  return MEDIA_MANIFEST.shots.find((shot) => shot.id === id)
}

export function shotsByGroup(group: string): MediaShotEntry[] {
  return MEDIA_MANIFEST.shots.filter((shot) => shot.group === group)
}
