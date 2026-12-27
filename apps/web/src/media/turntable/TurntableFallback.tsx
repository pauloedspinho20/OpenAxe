import { useMemo } from 'react'

import { useMediaStore } from '../mediaStore'
import styles from '../MediaCenter.module.css'

export interface TurntableFallbackProps {
  title: string
  artist: string
  peaks: readonly number[]
  viewActive: boolean
}

const FALLBACK_GROOVE_RADII = [75, 69, 63, 57, 51, 45, 39, 34]

export function TurntableFallback({ title, artist, peaks, viewActive }: TurntableFallbackProps) {
  const playing = useMediaStore((s) => s.playing)
  const speed = useMediaStore((s) => s.practice.speed)
  const semitones = useMediaStore((s) => s.practice.semitones)
  const loopActive = useMediaStore(
    (s) => s.practice.loopEnabled && s.practice.loopStart !== null && s.practice.loopEnd !== null,
  )

  const grooveBands = useMemo(() => {
    const pairCount = Math.floor(peaks.length / 2)
    return FALLBACK_GROOVE_RADII.map((r, i) => {
      let amp = 0.35
      if (pairCount > 0) {
        const idx = Math.min(
          pairCount - 1,
          Math.floor((i / FALLBACK_GROOVE_RADII.length) * pairCount),
        )
        amp = Math.min(
          1,
          Math.max(
            0.15,
            Math.max(Math.abs(peaks[idx * 2] ?? 0), Math.abs(peaks[idx * 2 + 1] ?? 0)),
          ),
        )
      }
      return { r, opacity: (0.28 + amp * 0.62).toFixed(2) }
    })
  }, [peaks])

  // In tenths of a degree: over a whole song the arm moves too little to render more often.
  const armDeg = useMediaStore((s) => {
    const progress = s.duration > 0 ? Math.min(1, Math.max(0, s.position / s.duration)) : 0
    return (s.playing || s.position > 0 ? 18 + progress * 22 : 0).toFixed(1)
  })
  const spinSec = (60 / 33.333 / Math.max(0.25, speed)).toFixed(2)
  const animState = playing && viewActive ? 'running' : 'paused'

  return (
    <div
      className={styles.turntableFallback}
      role="img"
      aria-label={`Turntable visualizer for ${title}`}
    >
      <svg className={styles.turntableSvg} viewBox="0 0 360 220" aria-hidden="true">
        <defs>
          <radialGradient id="oaVinylGrad" cx="50%" cy="50%" r="50%">
            <stop offset="0%" stopColor="#1b1f29" />
            <stop offset="68%" stopColor="#0d0f14" />
            <stop offset="100%" stopColor="#161922" />
          </radialGradient>
          <linearGradient id="oaBowtieGrad" x1="0%" y1="0%" x2="100%" y2="100%">
            <stop offset="0%" stopColor="rgba(196, 214, 255, 0.22)" />
            <stop offset="45%" stopColor="rgba(255, 255, 255, 0)" />
            <stop offset="55%" stopColor="rgba(255, 255, 255, 0)" />
            <stop offset="100%" stopColor="rgba(255, 138, 82, 0.16)" />
          </linearGradient>
        </defs>

        {/* Walnut & anodized plinth */}
        <rect
          x="26"
          y="16"
          width="308"
          height="188"
          rx="12"
          fill="#1b1512"
          stroke="var(--seam-strong)"
          strokeWidth="1.5"
        />
        <rect
          x="34"
          y="24"
          width="292"
          height="172"
          rx="8"
          fill="#151820"
          stroke="var(--seam)"
          strokeWidth="1"
        />

        {/* Strobe dome & Start/Stop status LED */}
        <circle
          cx="52"
          cy="158"
          r="5"
          fill={playing ? '#ff6a2b' : '#4a2b1d'}
          opacity={playing ? 0.9 : 0.45}
        />
        <circle
          cx="48"
          cy="180"
          r="4.5"
          fill={playing ? 'var(--state-on)' : 'var(--ink-3)'}
          opacity={playing ? 0.95 : 0.45}
        />

        {/* Pitch / velocity fader track on right */}
        <rect x="298" y="102" width="6" height="72" rx="3" fill="#0b0d11" stroke="var(--seam)" />
        <rect
          x="291"
          y={102 + (1 - Math.min(1, Math.max(0, (speed - 0.25) / 1.75))) * 60}
          width="20"
          height="10"
          rx="2"
          fill="var(--ink-2)"
        />

        {/* Platter + strobe / A-B loop ring */}
        <circle
          cx="154"
          cy="110"
          r="84"
          fill="none"
          stroke={loopActive ? 'var(--state-on)' : 'var(--seam-strong)'}
          strokeWidth={loopActive ? '2.5' : '1.5'}
          strokeDasharray={loopActive ? '6 4' : '2 4'}
          opacity={loopActive ? 0.9 : 0.6}
        />

        {/* Spinning vinyl disc with audio-modulated grooves */}
        <g
          className={styles.turntableDiscSpin}
          style={{
            animationDuration: `${spinSec}s`,
            animationPlayState: animState,
          }}
        >
          <circle cx="154" cy="110" r="80" fill="url(#oaVinylGrad)" stroke="#292e3b" />
          {grooveBands.map((g) => (
            <circle
              key={g.r}
              cx="154"
              cy="110"
              r={g.r}
              fill="none"
              stroke="#3b4354"
              strokeWidth="1.2"
              opacity={g.opacity}
            />
          ))}
          <circle
            cx="154"
            cy="110"
            r="27"
            fill="#1b1e27"
            stroke="var(--accent)"
            strokeWidth="1.5"
          />
          <circle
            cx="154"
            cy="110"
            r="14"
            fill="none"
            stroke="rgba(255,255,255,0.22)"
            strokeWidth="1"
          />
          <circle cx="154" cy="110" r="3.5" fill="#0c0e12" stroke="#9aa3b2" strokeWidth="1" />
          <line x1="154" y1="84" x2="154" y2="92" stroke="var(--accent)" strokeWidth="1.5" />
        </g>

        {/* Stationary anisotropic bowtie reflection */}
        <circle cx="154" cy="110" r="79" fill="url(#oaBowtieGrad)" pointerEvents="none" />

        {/* Articulated gimbal S-tonearm & cartridge */}
        <g
          style={{
            transformOrigin: '274px 48px',
            transform: `rotate(${armDeg}deg)`,
            transition: 'transform 180ms ease-out',
          }}
        >
          <circle cx="274" cy="48" r="12" fill="#2b303c" stroke="var(--seam-strong)" />
          <path
            d="M 274 34 L 274 114 L 254 148"
            fill="none"
            stroke="#aeb6c4"
            strokeWidth="3.5"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
          <rect
            x="247"
            y="146"
            width="11"
            height="16"
            rx="2"
            transform="rotate(28 252 154)"
            fill="#232730"
          />
          <circle cx="249" cy="158" r="2.2" fill={playing ? 'var(--accent)' : 'var(--ink-3)'} />
        </g>
      </svg>

      <div className={styles.fallbackMeta}>
        <span className={styles.fallbackTitle}>{title}</span>
        {artist && <span className={styles.fallbackArtist}>{artist}</span>}
        <span className={styles.fallbackStatus}>
          {playing ? `Playing · ${Math.round(speed * 100)}%` : 'Paused'}
          {semitones !== 0 ? ` · ${semitones > 0 ? '+' : ''}${semitones} st` : ''}
        </span>
      </div>
    </div>
  )
}
