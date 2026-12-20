/**
 * Interactive 6-room showcase for the homepage.
 *
 * Replaces the static 6-card grid with a hardware-style channel selector and
 * live preview stage. Switching rooms crossfades the screenshot and copy and
 * sends a frequency + shake impulse to the shared `HomeBackdrop` Three.js
 * Cymatics stage behind the section.
 */
import { HardwareButton, Led, ScreenshotFrame } from '@openaxe/ui'
import { useCallback, useEffect, useRef, useState, type KeyboardEvent } from 'react'

import styles from './RoomsShowcase.module.css'

export interface RoomSlide {
  readonly id: string
  readonly name: string
  readonly title: string
  readonly summary: string
  readonly alt: string
  readonly src: string
  readonly video?: string
  readonly width: number
  readonly height: number
  readonly highlights: readonly string[]
}

export interface RoomsShowcaseProps {
  rooms: readonly RoomSlide[]
  appUrl: string
}

export default function RoomsShowcase({ rooms, appUrl }: RoomsShowcaseProps) {
  const [activeIndex, setActiveIndex] = useState(0)
  const active = rooms[activeIndex] ?? rooms[0]
  const videoRef = useRef<HTMLVideoElement | null>(null)

  useEffect(() => {
    const el = videoRef.current
    if (!el || !active?.video) return
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return
    void el.play().catch(() => {})
  }, [active?.id, active?.video])

  const selectRoom = useCallback(
    (index: number) => {
      setActiveIndex((index + rooms.length) % rooms.length)
    },
    [rooms.length],
  )

  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.key === 'ArrowRight' || e.key === 'ArrowDown') {
      e.preventDefault()
      selectRoom(activeIndex + 1)
    } else if (e.key === 'ArrowLeft' || e.key === 'ArrowUp') {
      e.preventDefault()
      selectRoom(activeIndex - 1)
    } else if (e.key === 'Home') {
      e.preventDefault()
      selectRoom(0)
    } else if (e.key === 'End') {
      e.preventDefault()
      selectRoom(rooms.length - 1)
    }
  }

  if (!active) return null

  return (
    <div className={styles.root}>
      <div className={styles.tabs} role="tablist" aria-label="OpenAxe views" onKeyDown={onKeyDown}>
        {rooms.map((room, i) => {
          const selected = i === activeIndex
          return (
            <button
              key={room.id}
              type="button"
              role="tab"
              id={`room-tab-${room.id}`}
              aria-selected={selected}
              aria-controls={`room-panel-${room.id}`}
              tabIndex={selected ? 0 : -1}
              className={`${styles.tab}${selected ? ` ${styles.tabActive}` : ''}`}
              onClick={() => selectRoom(i)}
            >
              <span className={styles.tabIndex} aria-hidden="true">
                <Led on={selected} color="accent" />
                {String(i + 1).padStart(2, '0')}
              </span>
              <span className={styles.tabName}>{room.name}</span>
            </button>
          )
        })}
      </div>

      <div
        id={`room-panel-${active.id}`}
        role="tabpanel"
        aria-labelledby={`room-tab-${active.id}`}
        className={styles.stage}
      >
        <div key={active.id} className={styles.copy}>
          <span className={styles.eyebrow}>
            {String(activeIndex + 1).padStart(2, '0')} · {active.name}
          </span>
          <h3 className={styles.title}>{active.title}</h3>
          <p className={styles.summary}>{active.summary}</p>
          <ul className={styles.highlights}>
            {active.highlights.map((item) => (
              <li key={item}>{item}</li>
            ))}
          </ul>
          <div className={styles.actions}>
            <HardwareButton
              label={`Explore ${active.name}`}
              href={`/features/${active.id}`}
              variant="accent"
            />
            <HardwareButton label="Open the app" href={appUrl} />
          </div>
        </div>

        <div className={styles.media}>
          <div key={active.id} className={styles.mediaFrame}>
            <ScreenshotFrame label={active.name}>
              {active.video ? (
                <video
                  ref={videoRef}
                  src={active.video}
                  poster={active.src}
                  width={active.width}
                  height={active.height}
                  muted
                  loop
                  controls
                  playsInline
                  preload="metadata"
                  aria-label={active.alt}
                />
              ) : (
                <img
                  src={active.src}
                  alt={active.alt}
                  width={active.width}
                  height={active.height}
                  loading="lazy"
                  decoding="async"
                />
              )}
            </ScreenshotFrame>
          </div>
        </div>
      </div>
    </div>
  )
}
