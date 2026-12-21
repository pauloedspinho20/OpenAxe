/**
 * Built-in factory YouTube instrumental backing tracks across 7 genres
 * (blues, ambient, rock, metal, jazz, soul, pop), seeded once into the
 * PLAYER media library.
 */
import { parseEmbedUrl } from './embeds'
import { DEFAULT_PRACTICE, saveMedia, type MediaItem } from './mediaDb'
import { FACTORY_TAG } from './mediaViews'

export const FACTORY_MEDIA_KEY = 'openaxe:factory-media-seeded'

export type FactoryBackingGenre = 'blues' | 'ambient' | 'rock' | 'metal' | 'jazz' | 'soul' | 'pop'

export const FACTORY_BACKING_GENRES: readonly FactoryBackingGenre[] = [
  'blues',
  'ambient',
  'rock',
  'metal',
  'jazz',
  'soul',
  'pop',
]

export interface FactoryBackingTrackSpec {
  id: string
  videoId: string
  genre: FactoryBackingGenre
  name: string
  artist: string
  key?: string
  tempo?: number
}

const track = (
  genre: FactoryBackingGenre,
  videoId: string,
  name: string,
  artist: string,
  info?: { key?: string; tempo?: number },
): FactoryBackingTrackSpec => ({
  id: `factory:media:youtube:${videoId}`,
  videoId,
  genre,
  name,
  artist,
  ...(info?.key ? { key: info.key } : {}),
  ...(info?.tempo ? { tempo: info.tempo } : {}),
})

export const FACTORY_BACKING_TRACKS: readonly FactoryBackingTrackSpec[] = [
  // Blues
  track('blues', '8nad6XnlEUE', 'A Minor Blues Backing Track', 'Quist', { key: 'Am' }),
  track('blues', 'SHq-b3WDUAk', 'E Minor Groove Blues Backing Track', 'Quist', { key: 'Em' }),
  track('blues', 'zoZWlQrJMBQ', 'Elegant Blues Groove in G Minor', 'Elevated Jam Tracks', {
    key: 'Gm',
  }),

  // Ambient
  track('ambient', 'TqCwD4vgRWE', 'Ambient Groove in C Minor', "Jam'in Backing Tracks", {
    key: 'Cm',
  }),
  track('ambient', '1cJ0OdjMpJk', 'Ambient Rock in A Minor', 'rafamcm', { key: 'Am' }),
  track('ambient', 'coG7-XYbZ-0', 'Ambient Acoustic in Eb Major', 'Tom Bailey Backing Tracks', {
    key: 'Eb',
  }),

  // Rock
  track('rock', 'EY9pdLZs1W0', 'Hopeless Rock Jam in D Minor', 'Elevated Jam Tracks', {
    key: 'Dm',
  }),
  track('rock', 'WtF0sSOMrFs', 'Crying Spirit Rock Ballad in G Minor', 'minimalist guitar', {
    key: 'Gm',
  }),
  track('rock', 'bMNkz7zXprs', 'Rock Guitar Backing Track Jam', 'Nick Neblo'),

  // Metal
  track('metal', 'el0rzZtNieE', 'Heavy Metal in A Minor', 'Guitar Tricks', {
    key: 'Am',
    tempo: 102,
  }),
  track('metal', 'yQHrYSw3daY', 'Metal Jam in D Minor', 'LVLupGTR', { key: 'Dm' }),
  track('metal', 'R4opAxWw8xA', 'Heavy Metal in A Minor (124 BPM)', 'Travis Loizos Guitar', {
    key: 'Am',
    tempo: 124,
  }),

  // Jazz
  track('jazz', 'Mss0u20GmBo', 'Jazz 2-5-1 Medium Swing in C Major', 'Etienne de Loriol', {
    key: 'C',
  }),
  track('jazz', 'xmAD0TzR4C8', 'Jazz 1-6-2-5 Medium Swing in G Major', 'Quist', { key: 'G' }),
  track('jazz', 'nI_DNLAgp8I', 'Silky Smooth Jazz in D Minor', 'Jam Along Backing Tracks', {
    key: 'Dm',
    tempo: 103,
  }),

  // Soul
  track('soul', 'A5qs7lWpWZs', 'Neo Soul RnB Smooth Vibe in C Minor', 'Samurai Jam Tracks', {
    key: 'Cm',
    tempo: 91,
  }),
  track('soul', 'ig5NZn-vIlU', 'Magnetic Neo Soul in F Major', 'DixMusicStudio', {
    key: 'F',
    tempo: 102,
  }),
  track('soul', 'v0X1ofRryhU', 'Passionate Smooth Soul in E Minor', 'minimalist guitar', {
    key: 'Em',
    tempo: 70,
  }),

  // Pop
  track('pop', 'PlrAhwTLL5o', 'Pop Rock in C Major', 'Guitar Lessons TV', {
    key: 'C',
    tempo: 75,
  }),
  track('pop', 'nEEsfU-PC74', 'Pop Rock in A Minor (Am F C G)', 'TGuitar', {
    key: 'Am',
    tempo: 70,
  }),
  track('pop', '78-nA8U6Rj8', 'Pop Rock in A Major (A E Bm D)', 'TGuitar', {
    key: 'A',
    tempo: 80,
  }),
]

function readSeededIds(): Set<string> {
  if (typeof localStorage === 'undefined') return new Set()
  try {
    const raw = localStorage.getItem(FACTORY_MEDIA_KEY)
    if (!raw) return new Set()
    const parsed = JSON.parse(raw)
    if (!Array.isArray(parsed)) return new Set()
    return new Set(parsed.filter((x): x is string => typeof x === 'string'))
  } catch {
    return new Set()
  }
}

function writeSeededIds(ids: ReadonlySet<string>): void {
  if (typeof localStorage === 'undefined') return
  try {
    localStorage.setItem(FACTORY_MEDIA_KEY, JSON.stringify([...ids]))
  } catch {
    // Storage unavailable or full; ignore so loading the library still succeeds.
  }
}

export function clearFactoryMediaSeedState(): void {
  if (typeof localStorage === 'undefined') return
  localStorage.removeItem(FACTORY_MEDIA_KEY)
}

let inflight: Promise<MediaItem[]> | null = null

/**
 * Seed any not-yet-seeded factory YouTube backing tracks into the media library.
 * Tracks seeded ids in localStorage so tracks the user deletes are never re-added
 * on reload, while new factory tracks added in future releases seed automatically.
 */
export function seedFactoryBackingTracks(
  existingItems: readonly MediaItem[],
): Promise<MediaItem[]> {
  if (typeof localStorage === 'undefined') return Promise.resolve([])
  if (inflight) return inflight

  const run = async (): Promise<MediaItem[]> => {
    const seededIds = readSeededIds()
    const pending = FACTORY_BACKING_TRACKS.filter((spec) => !seededIds.has(spec.id))
    if (pending.length === 0) return []

    const existingById = new Set(existingItems.map((i) => i.id))
    const existingYoutubeIds = new Set(
      existingItems.filter((i) => i.embed?.provider === 'youtube').map((i) => i.embed!.externalId),
    )
    const added: MediaItem[] = []
    const baseTime = Date.now()

    for (let i = 0; i < pending.length; i++) {
      const spec = pending[i]!
      if (existingById.has(spec.id) || existingYoutubeIds.has(spec.videoId)) {
        seededIds.add(spec.id)
        continue
      }
      const embed = parseEmbedUrl(`https://www.youtube.com/watch?v=${spec.videoId}`)
      if (!embed) continue
      const info =
        spec.tempo !== undefined || spec.key !== undefined
          ? {
              ...(spec.tempo !== undefined ? { tempo: spec.tempo } : {}),
              ...(spec.key !== undefined ? { key: spec.key } : {}),
            }
          : null
      const item: MediaItem = {
        id: spec.id,
        kind: 'audio',
        name: spec.name,
        artist: spec.artist,
        fileName: embed.url,
        mime: '',
        size: 0,
        // Preserve catalog order when sortItems orders newest first.
        addedAt: baseTime + (pending.length - 1 - i),
        duration: 0,
        peaks: [],
        practice: {
          ...DEFAULT_PRACTICE,
          ...(spec.tempo !== undefined ? { bpm: spec.tempo } : {}),
        },
        markers: [],
        tags: [spec.genre, FACTORY_TAG],
        info,
        embed,
      }
      await saveMedia(item)
      added.push(item)
      seededIds.add(spec.id)
    }

    writeSeededIds(seededIds)
    return added
  }

  inflight = run().finally(() => {
    inflight = null
  })
  return inflight
}
