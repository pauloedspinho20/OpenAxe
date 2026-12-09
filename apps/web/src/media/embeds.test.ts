import { describe, expect, it } from 'vitest'

import {
  defaultEmbedTitle,
  nearestPlaybackRate,
  parseEmbedUrl,
  stepPlaybackRate,
  youtubeIframeSrc,
} from './embeds'

describe('media/embeds', () => {
  it('parses standard, short, music, shorts, live, and nocookie YouTube URLs', () => {
    const id = 'dQw4w9WgXcQ'
    const expected = {
      provider: 'youtube',
      url: `https://www.youtube.com/watch?v=${id}`,
      embedUrl: `https://www.youtube.com/embed/${id}?enablejsapi=1&rel=0`,
      externalId: id,
    }
    expect(parseEmbedUrl(`https://www.youtube.com/watch?v=${id}&t=42s`)).toEqual(expected)
    expect(parseEmbedUrl(`https://youtu.be/${id}?si=abc`)).toEqual(expected)
    expect(parseEmbedUrl(`https://music.youtube.com/watch?v=${id}`)).toEqual(expected)
    expect(parseEmbedUrl(`https://www.youtube.com/shorts/${id}`)).toEqual(expected)
    expect(parseEmbedUrl(`https://www.youtube.com/live/${id}`)).toEqual(expected)
    expect(parseEmbedUrl(`https://www.youtube-nocookie.com/embed/${id}`)).toEqual(expected)
  })

  it('parses Spotify share URLs, localized URLs, embed URLs, and URIs', () => {
    const id = '4uLU6hMCjMI75M1A2tKUQC'
    expect(parseEmbedUrl(`https://open.spotify.com/track/${id}?si=xyz`)).toEqual({
      provider: 'spotify',
      url: `https://open.spotify.com/track/${id}`,
      embedUrl: `https://open.spotify.com/embed/track/${id}?utm_source=generator&theme=0`,
      externalId: `track/${id}`,
    })
    expect(parseEmbedUrl(`https://open.spotify.com/intl-pt/album/${id}`)).toEqual({
      provider: 'spotify',
      url: `https://open.spotify.com/album/${id}`,
      embedUrl: `https://open.spotify.com/embed/album/${id}?utm_source=generator&theme=0`,
      externalId: `album/${id}`,
    })
    expect(parseEmbedUrl(`https://open.spotify.com/embed/playlist/${id}`)).toEqual({
      provider: 'spotify',
      url: `https://open.spotify.com/playlist/${id}`,
      embedUrl: `https://open.spotify.com/embed/playlist/${id}?utm_source=generator&theme=0`,
      externalId: `playlist/${id}`,
    })
    expect(parseEmbedUrl(`spotify:episode:${id}`)).toEqual({
      provider: 'spotify',
      url: `https://open.spotify.com/episode/${id}`,
      embedUrl: `https://open.spotify.com/embed/episode/${id}?utm_source=generator&theme=0`,
      externalId: `episode/${id}`,
    })
  })

  it('rejects untrusted hosts, javascript schemes, and malformed IDs', () => {
    expect(parseEmbedUrl('')).toBeNull()
    expect(parseEmbedUrl('javascript:alert(1)')).toBeNull()
    expect(parseEmbedUrl('https://evil.example/watch?v=dQw4w9WgXcQ')).toBeNull()
    expect(parseEmbedUrl('https://www.youtube.com/watch?v=short')).toBeNull()
    expect(parseEmbedUrl('https://open.spotify.com/user/someuser')).toBeNull()
    expect(parseEmbedUrl('https://open.spotify.com/track/bad!')).toBeNull()
  })

  it('builds youtubeIframeSrc with safe HTTP(S) origins only', () => {
    const embed = parseEmbedUrl('https://youtu.be/dQw4w9WgXcQ')!
    expect(youtubeIframeSrc(embed, 'https://app.openaxe.test')).toBe(
      'https://www.youtube.com/embed/dQw4w9WgXcQ?enablejsapi=1&rel=0&origin=https%3A%2F%2Fapp.openaxe.test',
    )
    expect(youtubeIframeSrc(embed, 'file://local')).toBe(
      'https://www.youtube.com/embed/dQw4w9WgXcQ?enablejsapi=1&rel=0',
    )
  })

  it('formats default titles and steps playback rates cleanly', () => {
    expect(defaultEmbedTitle(parseEmbedUrl('https://youtu.be/dQw4w9WgXcQ')!)).toBe(
      'YouTube (dQw4w9WgXcQ)',
    )
    expect(
      defaultEmbedTitle(parseEmbedUrl('https://open.spotify.com/playlist/4uLU6hMCjMI75M1A2tKUQC')!),
    ).toBe('Spotify Playlist')

    expect(nearestPlaybackRate(0.8)).toBe(0.75)
    expect(nearestPlaybackRate(1.3)).toBe(1.25)
    expect(stepPlaybackRate(1, -1)).toBe(0.75)
    expect(stepPlaybackRate(1, 1)).toBe(1.25)
    expect(stepPlaybackRate(0.25, -1)).toBe(0.25)
    expect(stepPlaybackRate(2, 1)).toBe(2)
  })
})
