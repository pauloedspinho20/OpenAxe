import { HardwareButton } from '@openaxe/ui'
import { LoopGlyph, MediaGlyph, SpotifyGlyph, YouTubeGlyph } from './icons'
import styles from './MediaCenter.module.css'
import type { MediaKind } from './mediaDb'
import { useMediaStore } from './mediaStore'
import { TransportButtons } from './TransportBar'

/** Compact transport bar that stays on screen while Tabs and Player are closed. */
export function MediaDock({ onOpen }: { onOpen: (kind: MediaKind) => void }) {
  const activeId = useMediaStore((s) => s.activeId)
  const playing = useMediaStore((s) => s.playing)
  const item = useMediaStore((s) => s.items.find((i) => i.id === s.activeId))
  const position = useMediaStore((s) => s.position)
  const duration = useMediaStore((s) => s.duration)
  const speed = useMediaStore((s) => s.practice.speed)
  const semitones = useMediaStore((s) => s.practice.semitones)
  const loopOn = useMediaStore((s) => s.practice.loopEnabled && s.practice.loopStart !== null)
  if (!activeId || !item) return null

  if (item.embed) {
    const providerLabel = item.embed.provider === 'youtube' ? 'YouTube' : 'Spotify'
    return (
      <div className={styles.dock} role="region" aria-label="Media player" data-tour="media-dock">
        <button
          type="button"
          className={styles.dockTitle}
          onClick={() => onOpen(item.kind)}
          title="Open in Player"
        >
          {item.embed.provider === 'youtube' ? (
            <YouTubeGlyph size={16} />
          ) : (
            <SpotifyGlyph size={16} />
          )}
          <span className={styles.dockName}>{item.name}</span>
        </button>
        <span className={styles.dockBadge}>{providerLabel}</span>
        <HardwareButton size="small" label="Open in Player" onClick={() => onOpen(item.kind)} />
      </div>
    )
  }

  const pct = duration > 0 ? (position / duration) * 100 : 0

  return (
    <div
      className={styles.dock}
      data-playing={playing ? 'true' : undefined}
      data-tour="media-dock"
      role="region"
      aria-label="Media player"
    >
      <div className={styles.dockProgress} aria-hidden="true">
        <div className={styles.dockProgressFill} style={{ width: `${pct}%` }} />
      </div>
      <button
        type="button"
        className={styles.dockTitle}
        onClick={() => onOpen(item.kind)}
        title={item.kind === 'audio' ? 'Open in Player' : 'Open in Tabs'}
      >
        <MediaGlyph size={16} />
        <span className={styles.dockName}>{item.name}</span>
      </button>
      <TransportButtons compact />
      <input
        className={styles.dockSeek}
        type="range"
        min={0}
        max={1000}
        value={Math.round(pct * 10)}
        onChange={(e) =>
          void useMediaStore.getState().seek((Number(e.target.value) / 1000) * duration)
        }
        aria-label="Seek"
      />
      <span className={styles.dockBadge} title="Speed">
        {Math.round(speed * 100)}%
      </span>
      {semitones !== 0 && (
        <span className={styles.dockBadge} title="Transpose">
          {semitones > 0 ? '+' : ''}
          {semitones} st
        </span>
      )}
      <HardwareButton
        size="small"
        iconOnly
        label="Toggle loop"
        title="A-B loop"
        icon={<LoopGlyph size={14} />}
        active={loopOn}
        tone="on"
        onClick={() => useMediaStore.getState().toggleLoop()}
      />
    </div>
  )
}
