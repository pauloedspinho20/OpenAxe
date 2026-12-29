import { ButtonGroup, HardwareButton, Stepper } from '@openaxe/ui'
import { useCallback, useEffect, useId, useRef, useState } from 'react'

import { getShellKind } from '../native/openaxe'
import { playerEmbedGain, useGlobalMixerStore } from '../state/globalMixerStore'
import { useIsMobile } from '../hooks/useViewport'
import { formatTime } from './decode'
import {
  DEFAULT_YOUTUBE_RATES,
  nearestPlaybackRate,
  parseEmbedUrl,
  stepPlaybackRate,
  youtubeIframeSrc,
} from './embeds'
import { PauseGlyph, PlayGlyph, SpotifyGlyph, YouTubeGlyph } from './icons'
import styles from './MediaCenter.module.css'
import { newMediaId, type MediaItem } from './mediaDb'
import { useMediaStore } from './mediaStore'
import * as I from './tabs/tabIcons'
import tabStyles from './tabs/TabWorkspace.module.css'
import { useRovingToolbar, WorkspacePopover } from './tabs/WorkspaceControls'
import { linkCount, START_KEY, type ToneSection } from './tone'
import { ToneLink, useToneFollower } from './ToneLink'

const YOUTUBE_ORIGINS = new Set(['https://www.youtube.com', 'https://www.youtube-nocookie.com'])

interface YouTubeInfoPayload {
  currentTime?: number
  duration?: number
  playerState?: number
  playbackRate?: number
  availablePlaybackRates?: number[]
  volume?: number
}

interface YouTubeMessage {
  event?: string
  info?: YouTubeInfoPayload
}

/** YouTube volume (0..100): the track's own, scaled by the mixer's PLAYER channel. */
function youtubeVolume(): number {
  const own = Math.min(1, Math.max(0, useMediaStore.getState().practice.volume))
  // Plugins have no Global Mixer.
  const gain = getShellKind() === 'plugin' ? 1 : playerEmbedGain(useGlobalMixerStore.getState())
  return Math.round(own * gain * 100)
}

export function EmbedView({
  item,
  libraryOpen,
  onToggleLibrary,
}: {
  item: MediaItem
  libraryOpen: boolean
  onToggleLibrary: () => void
}) {
  const embed = item.embed!
  const isYouTube = embed.provider === 'youtube'
  const live = useMediaStore((st) => st.items.find((i) => i.id === item.id)) ?? item
  const practice = useMediaStore((st) => st.practice)
  const isPhone = useIsMobile()
  const topbarRef = useRef<HTMLDivElement | null>(null)
  const footerRef = useRef<HTMLDivElement | null>(null)
  const topbarRoving = useRovingToolbar(topbarRef, 'horizontal')
  const footerRoving = useRovingToolbar(footerRef, 'horizontal')

  const iframeRef = useRef<HTMLIFrameElement | null>(null)
  const widgetId = useId()
  const readyRef = useRef(false)
  const lastLoopSeekRef = useRef(0)

  const [playing, setPlaying] = useState(false)
  const [currentTime, setCurrentTime] = useState(0)
  const [duration, setDuration] = useState(0)
  const [availableRates, setAvailableRates] = useState<readonly number[]>(DEFAULT_YOUTUBE_RATES)

  useEffect(() => {
    useMediaStore.getState().setEmbedPlaying(playing)
  }, [playing])

  useEffect(() => {
    return () => useMediaStore.getState().setEmbedPlaying(false)
  }, [item.id])

  const loopOn = practice.loopEnabled && practice.loopStart !== null
  const s = useMediaStore.getState()

  const sendYouTube = useCallback((func: string, args: unknown[] = []) => {
    const win = iframeRef.current?.contentWindow
    if (!win) return
    win.postMessage(JSON.stringify({ event: 'command', func, args }), 'https://www.youtube.com')
  }, [])

  const registerYouTubeListener = useCallback(() => {
    const win = iframeRef.current?.contentWindow
    if (!win) return
    win.postMessage(
      JSON.stringify({ event: 'listening', id: widgetId, channel: 'widget' }),
      'https://www.youtube.com',
    )
  }, [widgetId])

  // The iframe's audio cannot be routed through the engine, so its volume follows
  // both the track slider and the mixer's PLAYER and master strips.
  useEffect(() => {
    if (!isYouTube) return
    let sent = youtubeVolume()
    const push = () => {
      const next = youtubeVolume()
      if (next === sent || !readyRef.current) return
      sent = next
      sendYouTube('setVolume', [next])
    }
    const offMedia = useMediaStore.subscribe(push)
    const offMixer = useGlobalMixerStore.subscribe(push)
    return () => {
      offMedia()
      offMixer()
    }
  }, [isYouTube, sendYouTube])

  useEffect(() => {
    if (!isYouTube) return
    readyRef.current = false
    let attempts = 0
    const pollHandshake = window.setInterval(() => {
      if (readyRef.current || attempts >= 15) {
        window.clearInterval(pollHandshake)
        return
      }
      attempts += 1
      registerYouTubeListener()
    }, 300)

    const onMessage = (event: MessageEvent) => {
      if (!YOUTUBE_ORIGINS.has(event.origin)) return
      const win = iframeRef.current?.contentWindow
      if (!win || event.source !== win) return
      if (typeof event.data !== 'string') return
      let msg: YouTubeMessage
      try {
        msg = JSON.parse(event.data) as YouTubeMessage
      } catch {
        return
      }
      if (msg.event === 'onReady') {
        readyRef.current = true
        const st = useMediaStore.getState()
        const snapped = nearestPlaybackRate(st.practice.speed, availableRates)
        if (snapped !== 1) sendYouTube('setPlaybackRate', [snapped])
        const vol = youtubeVolume()
        if (vol !== 100) sendYouTube('setVolume', [vol])
        return
      }
      if (msg.event !== 'infoDelivery' || !msg.info) return
      if (!readyRef.current) {
        readyRef.current = true
        const st = useMediaStore.getState()
        const snapped = nearestPlaybackRate(
          st.practice.speed,
          Array.isArray(msg.info.availablePlaybackRates) && msg.info.availablePlaybackRates.length
            ? msg.info.availablePlaybackRates
            : availableRates,
        )
        if (snapped !== 1) sendYouTube('setPlaybackRate', [snapped])
        const vol = youtubeVolume()
        if (vol !== 100) sendYouTube('setVolume', [vol])
      }
      const info = msg.info
      if (Array.isArray(info.availablePlaybackRates) && info.availablePlaybackRates.length > 0) {
        setAvailableRates(info.availablePlaybackRates.filter((n) => typeof n === 'number'))
      }
      if (typeof info.duration === 'number' && Number.isFinite(info.duration)) {
        setDuration(info.duration)
      }
      if (typeof info.playerState === 'number') {
        setPlaying(info.playerState === 1)
      }
      if (typeof info.currentTime === 'number' && Number.isFinite(info.currentTime)) {
        setCurrentTime(info.currentTime)
        const st = useMediaStore.getState()
        const { loopEnabled, loopStart, loopEnd } = st.practice
        const isPlayingNow = typeof info.playerState === 'number' ? info.playerState === 1 : playing
        if (
          loopEnabled &&
          loopStart !== null &&
          loopEnd !== null &&
          loopEnd > loopStart &&
          isPlayingNow &&
          info.currentTime >= loopEnd &&
          Date.now() - lastLoopSeekRef.current > 400
        ) {
          lastLoopSeekRef.current = Date.now()
          sendYouTube('seekTo', [loopStart, true])
        }
      }
    }

    window.addEventListener('message', onMessage)
    return () => {
      window.clearInterval(pollHandshake)
      window.removeEventListener('message', onMessage)
    }
  }, [isYouTube, registerYouTubeListener, sendYouTube, availableRates, playing])

  const toneSections: ToneSection[] = isYouTube
    ? [
        { key: START_KEY, label: 'Start', at: 0 },
        ...live.markers.map((m) => ({ key: m.id, label: `Marker ${m.label}`, at: m.time })),
      ]
    : [{ key: START_KEY, label: 'Start', at: 0 }]

  useToneFollower(
    live.tone,
    toneSections,
    isYouTube ? currentTime + 0.15 * practice.speed : 0,
    isYouTube && playing,
  )

  const addMarker = () => {
    const label = String.fromCharCode(65 + (live.markers.length % 26))
    const markers = [...live.markers, { id: newMediaId(), label, time: currentTime }].sort(
      (a, b) => a.time - b.time,
    )
    void s.updateItem(item.id, { markers })
  }

  const seekYouTube = (seconds: number) => {
    setCurrentTime(seconds)
    sendYouTube('seekTo', [seconds, true])
  }

  const setSpeedRate = (next: number) => {
    const clamped = nearestPlaybackRate(next, availableRates)
    s.setSpeed(clamped)
    sendYouTube('setPlaybackRate', [clamped])
  }

  const origin = typeof window !== 'undefined' ? window.location.origin : undefined
  // Defense-in-depth: re-validate persisted/imported embed URLs before rendering
  // into <iframe src> or <a href>.
  const safeEmbed = parseEmbedUrl(embed.url)
  const iframeSrc = safeEmbed
    ? safeEmbed.provider === 'youtube'
      ? youtubeIframeSrc(safeEmbed, origin)
      : safeEmbed.embedUrl
    : 'about:blank'
  const externalHref = safeEmbed?.url ?? undefined

  return (
    <div className={`${tabStyles.ws} ${styles.audioWs}`}>
      <header
        ref={topbarRef}
        className={tabStyles.topbar}
        role="toolbar"
        aria-label={isYouTube ? 'YouTube player header' : 'Spotify player header'}
        {...topbarRoving}
      >
        <div className={tabStyles.topLeft}>
          <HardwareButton
            size="small"
            focusableWhenDisabled
            label="Library"
            ariaLabel={libraryOpen ? 'Hide library' : 'Show library'}
            hideLabelBelow="md"
            icon={<I.LibraryIcon size={15} />}
            active={libraryOpen}
            onClick={onToggleLibrary}
          />
          <span className={styles.embedBadge} title={isYouTube ? 'YouTube embed' : 'Spotify embed'}>
            {isYouTube ? <YouTubeGlyph size={14} /> : <SpotifyGlyph size={14} />}
            <span>{isYouTube ? 'YouTube' : 'Spotify'}</span>
          </span>
          <div className={tabStyles.songTitle} title={embed.url}>
            <strong>{live.name}</strong>
            {live.artist && <span>{live.artist}</span>}
          </div>
        </div>
        <div className={tabStyles.topRight}>
          {externalHref && (
            <a
              className={styles.embedExternalLink}
              href={externalHref}
              target="_blank"
              rel="noopener noreferrer"
              title={`Open on ${isYouTube ? 'YouTube' : 'Spotify'}`}
            >
              Open ↗
            </a>
          )}
          <span data-tour="media-tonelink" style={{ display: 'inline-flex' }}>
            <WorkspacePopover
              label="Tone"
              triggerText="Tone"
              icon={<I.ToneIcon size={15} />}
              active={linkCount(live.tone) > 0}
              tone="on"
              width="tone"
              sheetOnMobile
              title={
                isYouTube
                  ? 'Rig tone for this video: a preset and scene per marker'
                  : 'Rig tone for this link: switches your preset and scene when opened'
              }
            >
              <ToneLink
                tone={live.tone ?? null}
                sections={toneSections}
                onChange={(tone) => void useMediaStore.getState().updateItem(item.id, { tone })}
              />
            </WorkspacePopover>
          </span>
          {isYouTube && (
            <div className={styles.markers}>
              <HardwareButton
                size="small"
                focusableWhenDisabled
                label="+ Marker"
                ariaLabel="Add section marker at playhead"
                hideLabelBelow="sm"
                icon={<I.SectionIcon size={15} />}
                onClick={addMarker}
              />
              {live.markers.map((m, i) => {
                const next = live.markers[i + 1]?.time ?? duration
                return (
                  <span key={m.id} className={styles.markerChip}>
                    <button
                      type="button"
                      onClick={() => seekYouTube(m.time)}
                      title={`Go to ${m.label} (${formatTime(m.time)})`}
                    >
                      {m.label}
                    </button>
                    {next > m.time && (
                      <button
                        type="button"
                        onClick={() => s.setLoop(m.time, next, true)}
                        title={`Loop section ${m.label}`}
                        aria-label={`Loop section ${m.label}`}
                      >
                        <I.LoopIcon size={12} />
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() =>
                        void s.updateItem(item.id, {
                          markers: live.markers.filter((x) => x.id !== m.id),
                        })
                      }
                      aria-label={`Remove marker ${m.label}`}
                      title="Remove marker"
                    >
                      ×
                    </button>
                  </span>
                )
              })}
            </div>
          )}
        </div>
      </header>

      <div className={styles.embedStage}>
        {isYouTube ? (
          <div className={styles.embedFrame}>
            <iframe
              ref={iframeRef}
              src={iframeSrc}
              title={live.name}
              allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture; web-share"
              allowFullScreen
              onLoad={registerYouTubeListener}
            />
          </div>
        ) : (
          <div className={styles.spotifyWrap}>
            <iframe
              src={iframeSrc}
              title={live.name}
              height={352}
              allow="autoplay; clipboard-write; encrypted-media; fullscreen; picture-in-picture"
              loading="lazy"
            />
          </div>
        )}
      </div>

      <footer
        ref={footerRef}
        className={tabStyles.footer}
        role="toolbar"
        aria-label={isYouTube ? 'YouTube player controls' : 'Spotify player notice'}
        data-tour="media-transport"
        {...footerRoving}
      >
        {isYouTube ? (
          <>
            <HardwareButton
              size="small"
              focusableWhenDisabled
              iconOnly
              label={playing ? 'Pause' : 'Play'}
              icon={playing ? <PauseGlyph size={15} /> : <PlayGlyph size={15} />}
              active={playing}
              tone="on"
              onClick={() => sendYouTube(playing ? 'pauseVideo' : 'playVideo')}
            />
            <span className={styles.time} style={{ fontSize: 12 }}>
              {formatTime(currentTime)}
              {duration > 0 ? ` / ${formatTime(duration)}` : ''}
            </span>
            {isPhone ? (
              <HardwareButton
                size="small"
                focusableWhenDisabled
                iconOnly
                label={loopOn ? 'Loop on' : 'Loop off'}
                icon={<I.LoopIcon size={15} />}
                active={loopOn}
                tone="on"
                onClick={() => s.toggleLoop()}
              />
            ) : (
              <ButtonGroup label="A-B loop" focusableWhenDisabled>
                <HardwareButton
                  size="small"
                  focusableWhenDisabled
                  label="Loop"
                  ariaLabel={loopOn ? 'Loop on' : 'Loop off'}
                  icon={<I.LoopIcon size={15} />}
                  active={loopOn}
                  tone="on"
                  onClick={() => s.toggleLoop()}
                />
                <HardwareButton
                  size="small"
                  focusableWhenDisabled
                  label="A"
                  ariaLabel="Set loop start here"
                  onClick={() => s.setLoopPoint('start', currentTime)}
                />
                <HardwareButton
                  size="small"
                  focusableWhenDisabled
                  label="B"
                  ariaLabel="Set loop end here"
                  onClick={() => s.setLoopPoint('end', currentTime)}
                />
              </ButtonGroup>
            )}
            <Stepper
              label="Speed (pitch preserved)"
              value={`${Math.round(nearestPlaybackRate(practice.speed, availableRates) * 100)}%`}
              decrementIcon={<I.MinusIcon size={14} />}
              incrementIcon={<I.PlusIcon size={14} />}
              decrementLabel="Slower"
              incrementLabel="Faster"
              resetLabel={`Speed ${Math.round(practice.speed * 100)}%, reset to 100%`}
              resetTitle="Speed — click to reset to 100%"
              focusableWhenDisabled
              onDecrement={() => setSpeedRate(stepPlaybackRate(practice.speed, -1, availableRates))}
              onIncrement={() => setSpeedRate(stepPlaybackRate(practice.speed, 1, availableRates))}
              onReset={() => setSpeedRate(1)}
            />
            {!isPhone && (
              <>
                <span
                  className={styles.embedNote}
                  title="Pitch shifting is unavailable for YouTube iframes because browsers block cross-origin Web Audio routing. Use local audio files or a Pitch Shifter block in RIG."
                >
                  Pitch: N/A (YouTube iframe)
                </span>
                <ButtonGroup label="Track volume" title="YouTube volume">
                  <I.VolumeIcon size={15} />
                  <input
                    className={styles.volume}
                    type="range"
                    min={0}
                    max={100}
                    value={Math.round(Math.min(1, Math.max(0, practice.volume)) * 100)}
                    onChange={(e) => {
                      const pct = Number(e.target.value)
                      s.setVolume(pct / 100)
                    }}
                    onDoubleClick={() => {
                      s.setVolume(1)
                    }}
                    aria-label="Track volume"
                  />
                </ButtonGroup>
              </>
            )}
          </>
        ) : (
          <span className={styles.embedNote}>
            Speed and pitch shifting are unavailable for Spotify embeds (DRM / IFrame API limit).
            Import a local audio file for full speed, transpose, and A-B loop controls.
          </span>
        )}
      </footer>
    </div>
  )
}
