import type { MediaItem } from '../mediaDb'
import { useMediaStore } from '../mediaStore'
import { INSTRUMENTS } from './instruments'
import { newSongTex, type NewSongOptions } from './scoreOps'

/** Build a song as AlphaTex and import it through the normal library path. */
export async function createSong(o: NewSongOptions): Promise<MediaItem | null> {
  const name = `${o.artist ? `${o.artist} - ` : ''}${o.title || 'Untitled'}.atex`
  const added = await useMediaStore
    .getState()
    .importFiles([new File([newSongTex(o)], name, { type: 'text/plain' })])
  return added[0] ?? null
}

/** An empty 16-bar 4/4 song on the default instrument, for an empty TABS library. */
export function createBlankSong(): Promise<MediaItem | null> {
  return createSong({
    title: 'Untitled',
    artist: '',
    tempo: 120,
    numerator: 4,
    denominator: 4,
    bars: 16,
    instrument: INSTRUMENTS[0]!,
  })
}
