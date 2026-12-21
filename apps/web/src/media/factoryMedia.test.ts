// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { parseEmbedUrl } from './embeds'
import {
  clearFactoryMediaSeedState,
  FACTORY_BACKING_GENRES,
  FACTORY_BACKING_TRACKS,
  FACTORY_MEDIA_KEY,
  seedFactoryBackingTracks,
} from './factoryMedia'
import { sortItems } from './library'
import { DEFAULT_PRACTICE, type MediaItem } from './mediaDb'
import { FACTORY_TAG } from './mediaViews'

const saveMediaMock = vi.fn(async (_item: MediaItem) => {})

vi.mock('./mediaDb', async () => {
  const actual = await vi.importActual<typeof import('./mediaDb')>('./mediaDb')
  return {
    ...actual,
    saveMedia: (item: MediaItem) => saveMediaMock(item),
  }
})

describe('factory YouTube backing tracks', () => {
  beforeEach(() => {
    localStorage.clear()
    saveMediaMock.mockClear()
  })

  afterEach(() => {
    localStorage.clear()
  })

  it('provides 3 distinct valid YouTube tracks for every requested genre', () => {
    expect(FACTORY_BACKING_TRACKS).toHaveLength(FACTORY_BACKING_GENRES.length * 3)

    const videoIds = new Set<string>()
    for (const genre of FACTORY_BACKING_GENRES) {
      const tracks = FACTORY_BACKING_TRACKS.filter((t) => t.genre === genre)
      expect(tracks).toHaveLength(3)
      for (const t of tracks) {
        expect(videoIds.has(t.videoId)).toBe(false)
        videoIds.add(t.videoId)
        const embed = parseEmbedUrl(`https://www.youtube.com/watch?v=${t.videoId}`)
        expect(embed).not.toBeNull()
        expect(embed?.provider).toBe('youtube')
        expect(embed?.externalId).toBe(t.videoId)
      }
    }
  })

  it('seeds all 21 tracks once, respects existing embeds, and does not re-seed deleted items', async () => {
    const first = await seedFactoryBackingTracks([])
    expect(first).toHaveLength(21)
    expect(sortItems(first).map((i) => i.id)).toEqual(FACTORY_BACKING_TRACKS.map((t) => t.id))
    for (const item of first) {
      expect(item.kind).toBe('audio')
      expect(item.embed?.provider).toBe('youtube')
      expect(item.tags).toContain(FACTORY_TAG)
      expect(item.tags).toHaveLength(2)
    }
    expect(saveMediaMock).toHaveBeenCalledTimes(21)
    expect(localStorage.getItem(FACTORY_MEDIA_KEY)).toBeTruthy()

    // Reloading after user deletes items does not re-seed them.
    const second = await seedFactoryBackingTracks([])
    expect(second).toEqual([])
    expect(saveMediaMock).toHaveBeenCalledTimes(21)

    // After factory reset, seeding skips any YouTube video already in the library.
    clearFactoryMediaSeedState()
    const existing: MediaItem = {
      id: 'user-added',
      kind: 'audio',
      name: 'Already Added',
      artist: '',
      fileName: `https://www.youtube.com/watch?v=${FACTORY_BACKING_TRACKS[0]!.videoId}`,
      mime: '',
      size: 0,
      addedAt: 1,
      duration: 0,
      peaks: [],
      practice: { ...DEFAULT_PRACTICE },
      markers: [],
      embed: parseEmbedUrl(`https://www.youtube.com/watch?v=${FACTORY_BACKING_TRACKS[0]!.videoId}`),
    }
    const third = await seedFactoryBackingTracks([existing])
    expect(third).toHaveLength(20)
    expect(third.some((i) => i.embed?.externalId === FACTORY_BACKING_TRACKS[0]!.videoId)).toBe(
      false,
    )
  })
})
