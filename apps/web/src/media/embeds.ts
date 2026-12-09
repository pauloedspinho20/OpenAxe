export type EmbedProvider = 'youtube' | 'spotify'
export type SpotifyEntityType = 'track' | 'album' | 'playlist' | 'episode' | 'show'

export interface MediaEmbed {
  provider: EmbedProvider
  /** Canonical share URL (e.g. https://www.youtube.com/watch?v=... or https://open.spotify.com/track/...). */
  url: string
  /** Safe allow-listed iframe embed URL. */
  embedUrl: string
  /** Provider-specific stable identifier (`<videoId>` for YouTube, `<type>/<id>` for Spotify). */
  externalId: string
}

const YOUTUBE_HOSTS = new Set([
  'youtube.com',
  'www.youtube.com',
  'm.youtube.com',
  'music.youtube.com',
  'youtube-nocookie.com',
  'www.youtube-nocookie.com',
])
const YOUTUBE_ID_RE = /^[A-Za-z0-9_-]{11}$/
const SPOTIFY_URI_RE = /^spotify:(track|album|playlist|episode|show):([A-Za-z0-9]{10,40})$/
const SPOTIFY_ID_RE = /^[A-Za-z0-9]{10,40}$/
const SPOTIFY_TYPES = new Set<SpotifyEntityType>(['track', 'album', 'playlist', 'episode', 'show'])

export const DEFAULT_YOUTUBE_RATES: readonly number[] = [0.25, 0.5, 0.75, 1, 1.25, 1.5, 1.75, 2]

function makeYouTubeEmbed(id: string): MediaEmbed | null {
  if (!YOUTUBE_ID_RE.test(id)) return null
  return {
    provider: 'youtube',
    url: `https://www.youtube.com/watch?v=${id}`,
    embedUrl: `https://www.youtube.com/embed/${id}?enablejsapi=1&rel=0`,
    externalId: id,
  }
}

function makeSpotifyEmbed(type: SpotifyEntityType, id: string): MediaEmbed | null {
  if (!SPOTIFY_TYPES.has(type) || !SPOTIFY_ID_RE.test(id)) return null
  return {
    provider: 'spotify',
    url: `https://open.spotify.com/${type}/${id}`,
    embedUrl: `https://open.spotify.com/embed/${type}/${id}?utm_source=generator&theme=0`,
    externalId: `${type}/${id}`,
  }
}

/**
 * Parses a YouTube or Spotify share/embed URL (or `spotify:<type>:<id>` URI)
 * into a strictly allow-listed `MediaEmbed`, or returns `null` if invalid/unsupported.
 */
export function parseEmbedUrl(raw: string): MediaEmbed | null {
  const input = raw.trim()
  if (!input) return null

  const uriMatch = SPOTIFY_URI_RE.exec(input)
  if (uriMatch) {
    return makeSpotifyEmbed(uriMatch[1] as SpotifyEntityType, uriMatch[2]!)
  }

  let parsed: URL
  try {
    parsed = new URL(input)
  } catch {
    return null
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return null

  const host = parsed.hostname.toLowerCase()
  const segments = parsed.pathname.split('/').filter(Boolean)

  if (host === 'youtu.be') {
    return segments[0] ? makeYouTubeEmbed(segments[0]) : null
  }

  if (YOUTUBE_HOSTS.has(host)) {
    const v = parsed.searchParams.get('v')
    if (v) return makeYouTubeEmbed(v)
    if (
      (segments[0] === 'embed' || segments[0] === 'shorts' || segments[0] === 'live') &&
      segments[1]
    ) {
      return makeYouTubeEmbed(segments[1])
    }
    return null
  }

  if (host === 'open.spotify.com') {
    let idx = 0
    if (segments[idx]?.startsWith('intl-')) idx += 1
    if (segments[idx] === 'embed') idx += 1
    const type = segments[idx] as SpotifyEntityType | undefined
    const id = segments[idx + 1]
    if (!type || !id) return null
    return makeSpotifyEmbed(type, id)
  }

  return null
}

/** Builds the YouTube iframe `src`, optionally including the host `origin` for JS postMessage API. */
export function youtubeIframeSrc(embed: MediaEmbed, origin?: string): string {
  const base = `https://www.youtube.com/embed/${embed.externalId}?enablejsapi=1&rel=0`
  if (origin && (origin.startsWith('http://') || origin.startsWith('https://'))) {
    return `${base}&origin=${encodeURIComponent(origin)}`
  }
  return base
}

/** Human-readable fallback title when metadata cannot be fetched or isn't supplied. */
export function defaultEmbedTitle(embed: MediaEmbed): string {
  if (embed.provider === 'youtube') return `YouTube (${embed.externalId})`
  const entity = embed.externalId.split('/')[0] ?? 'track'
  const label = entity.charAt(0).toUpperCase() + entity.slice(1)
  return `Spotify ${label}`
}

/** Picks the closest supported playback rate to `target`. */
export function nearestPlaybackRate(
  target: number,
  available: readonly number[] = DEFAULT_YOUTUBE_RATES,
): number {
  const rates = available.length > 0 ? available : DEFAULT_YOUTUBE_RATES
  let best = rates[0]!
  let bestDiff = Math.abs(target - best)
  for (const r of rates) {
    const diff = Math.abs(target - r)
    if (diff < bestDiff) {
      best = r
      bestDiff = diff
    }
  }
  return best
}

/** Steps to the previous (-1) or next (+1) rate in `available`, clamped to bounds. */
export function stepPlaybackRate(
  current: number,
  delta: -1 | 1,
  available: readonly number[] = DEFAULT_YOUTUBE_RATES,
): number {
  const rates = [...(available.length > 0 ? available : DEFAULT_YOUTUBE_RATES)].sort(
    (a, b) => a - b,
  )
  const closest = nearestPlaybackRate(current, rates)
  const idx = rates.indexOf(closest)
  const nextIdx = Math.min(rates.length - 1, Math.max(0, idx + delta))
  return rates[nextIdx]!
}

/**
 * Best-effort metadata fetch for an embed. YouTube's oEmbed endpoint sends CORS
 * headers and returns title/author; Spotify's oEmbed does not allow browser CORS
 * fetches, so it returns `null` cleanly.
 */
export async function fetchEmbedMetadata(
  embed: MediaEmbed,
): Promise<{ name?: string; artist?: string } | null> {
  if (embed.provider !== 'youtube' || typeof fetch !== 'function') return null
  const controller = typeof AbortController !== 'undefined' ? new AbortController() : null
  const timer = controller ? setTimeout(() => controller.abort(), 4000) : null
  try {
    const endpoint = `https://www.youtube.com/oembed?url=${encodeURIComponent(embed.url)}&format=json`
    const res = await fetch(endpoint, controller ? { signal: controller.signal } : undefined)
    if (!res.ok) return null
    const data = (await res.json()) as { title?: unknown; author_name?: unknown }
    const name = typeof data.title === 'string' ? data.title.trim() : ''
    const artist = typeof data.author_name === 'string' ? data.author_name.trim() : ''
    if (!name && !artist) return null
    return {
      ...(name ? { name } : {}),
      ...(artist ? { artist } : {}),
    }
  } catch {
    return null
  } finally {
    if (timer) clearTimeout(timer)
  }
}
