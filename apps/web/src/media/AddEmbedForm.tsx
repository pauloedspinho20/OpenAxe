import { HardwareButton } from '@openaxe/ui'
import { useState } from 'react'

import { parseEmbedUrl } from './embeds'
import styles from './MediaCenter.module.css'
import { useMediaStore } from './mediaStore'
import tabStyles from './tabs/TabWorkspace.module.css'

export function AddEmbedForm({ onDone }: { onDone: (created?: boolean) => void }) {
  const [url, setUrl] = useState('')
  const [name, setName] = useState('')
  const [artist, setArtist] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const detected = parseEmbedUrl(url)

  const submit = async () => {
    if (!detected) {
      setError('Enter a valid YouTube or Spotify URL (track, album, playlist, or video).')
      return
    }
    setBusy(true)
    setError(null)
    try {
      const item = await useMediaStore.getState().addEmbed({
        url,
        name: name.trim() || undefined,
        artist: artist.trim() || undefined,
      })
      await useMediaStore.getState().open(item.id)
      onDone(true)
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setBusy(false)
    }
  }

  return (
    <form
      className={tabStyles.songPanel}
      data-tour="player-embed-form"
      onSubmit={(e) => {
        e.preventDefault()
        void submit()
      }}
      aria-label="Add URL"
    >
      <label className={tabStyles.field}>
        <span>
          YouTube or Spotify URL
          {detected && (
            <span className={styles.embedBadge} style={{ marginLeft: 8 }}>
              {detected.provider === 'youtube' ? 'YouTube' : 'Spotify'}
            </span>
          )}
        </span>
        <input
          type="url"
          value={url}
          onChange={(e) => {
            setUrl(e.target.value)
            if (error) setError(null)
          }}
          placeholder="https://www.youtube.com/watch?v=... or https://open.spotify.com/track/..."
          autoFocus
        />
      </label>
      <label className={tabStyles.field}>
        <span>Title (optional)</span>
        <input
          value={name}
          onChange={(e) => setName(e.target.value)}
          placeholder="Auto-filled for YouTube, or enter a custom title"
        />
      </label>
      <label className={tabStyles.field}>
        <span>Artist / Channel (optional)</span>
        <input
          value={artist}
          onChange={(e) => setArtist(e.target.value)}
          placeholder="Optional artist or channel name"
        />
      </label>
      {error && (
        <div className={styles.errorNotice} role="alert">
          {error}
        </div>
      )}
      <p className="label" style={{ margin: 0 }}>
        YouTube supports speed (velocity), A-B loops, markers, and ToneLink. Pitch shifting is not
        supported by YouTube or Spotify iframes (Spotify embeds also lock playback speed).
      </p>
      <div className={tabStyles.paletteGroup}>
        <HardwareButton
          type="submit"
          variant="accent"
          label={busy ? 'Adding…' : 'Add to library'}
          disabled={busy}
        />
        <HardwareButton label="Cancel" onClick={() => onDone(false)} />
      </div>
    </form>
  )
}
