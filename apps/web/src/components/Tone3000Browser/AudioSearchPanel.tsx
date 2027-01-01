import { useEffect, useMemo, useRef, useState } from 'react'
import { HardwareButton, OutlineButton, PauseIcon, PlayIcon, Spinner } from '@openaxe/ui'
import { CloseIcon } from '../../../../../packages/ui/src/icons/GeneraIcons'
import { apiFindSimilarModels, embedAudioWav } from '../../tone3000/client'
import {
  TONE2VEC_MAX_SECONDS,
  TONE2VEC_MIN_SECONDS,
  computeWaveformPeaks,
  decodeAudioToMono,
  defaultTrimRange,
  prepareTone2VecWav,
  type DecodedMonoAudio,
} from '../../tone3000/audioPrep'
import type { SeedAudioClip } from '../../tone3000/browserStore'
import type { Gear, SimilarModelMatch } from '../../tone3000/types'
import styles from './AudioSearchPanel.module.css'

const NOT_AUTHENTICATED = 'Not authenticated'
const SIMILAR_LIMIT = 25

export interface AudioSearchResult {
  filename: string
  startSec: number
  endSec: number
  embedding: number[]
  matches: SimilarModelMatch[]
}

interface Props {
  /** Null for every type. */
  gear: Gear | null
  context: AudioContext | null
  /** Optional pre-decoded clip seeded from Looper or CAPTURE. */
  seedClip?: SeedAudioClip | null | undefined
  onResults: (result: AudioSearchResult) => void
  onNeedsConnect: () => void
  onClose: () => void
}

type BusyStage = 'decoding' | 'preparing' | 'uploading' | 'analyzing' | 'searching' | null

const STAGE_LABELS: Record<Exclude<BusyStage, null>, string> = {
  decoding: 'Decoding audio',
  preparing: 'Preparing 48 kHz mono WAV',
  uploading: 'Uploading clip to TONE3000',
  analyzing: 'Analyzing tone with Tone2Vec',
  searching: 'Finding similar captures',
}

function formatTime(sec: number): string {
  const m = Math.floor(sec / 60)
  const s = sec - m * 60
  return m > 0 ? `${m}:${s.toFixed(1).padStart(4, '0')}` : `${s.toFixed(1)}s`
}

export function AudioSearchPanel({
  gear,
  context,
  seedClip = null,
  onResults,
  onNeedsConnect,
  onClose,
}: Props) {
  const fileInputRef = useRef<HTMLInputElement | null>(null)
  const abortRef = useRef<AbortController | null>(null)
  const playbackRef = useRef<{
    source: AudioBufferSourceNode
    ownCtx?: AudioContext | undefined
  } | null>(null)
  const embeddingCacheRef = useRef<Map<string, number[]>>(new Map())

  const [dragging, setDragging] = useState(false)
  const [filename, setFilename] = useState<string | null>(seedClip?.name ?? null)
  const [fileKey, setFileKey] = useState<string>(
    seedClip ? `seed:${seedClip.name}:${seedClip.audio.samples.length}` : '',
  )
  const [decoded, setDecoded] = useState<DecodedMonoAudio | null>(seedClip?.audio ?? null)
  const [diDecoded, setDiDecoded] = useState<DecodedMonoAudio | null>(seedClip?.di ?? null)
  const initialRange = seedClip
    ? defaultTrimRange(seedClip.audio.durationSec)
    : { startSec: 0, endSec: 0 }
  const [startSec, setStartSec] = useState(initialRange.startSec)
  const [endSec, setEndSec] = useState(initialRange.endSec)
  const [playing, setPlaying] = useState(false)
  const [stage, setStage] = useState<BusyStage>(null)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    if (!seedClip) return
    if (seedClip.audio.durationSec < TONE2VEC_MIN_SECONDS) {
      setDecoded(null)
      setDiDecoded(null)
      setFilename(null)
      setError(
        `Audio clip is too short (${seedClip.audio.durationSec.toFixed(1)} s). Tone2Vec needs at least ${TONE2VEC_MIN_SECONDS} seconds.`,
      )
      return
    }
    const range = defaultTrimRange(seedClip.audio.durationSec)
    setDecoded(seedClip.audio)
    setDiDecoded(seedClip.di ?? null)
    setFilename(seedClip.name)
    setFileKey(
      `seed:${seedClip.name}:${seedClip.audio.samples.length}:${seedClip.di ? 'di' : 'wet'}`,
    )
    setStartSec(range.startSec)
    setEndSec(range.endSec)
    setError(null)
  }, [seedClip])

  const peaks = useMemo(() => (decoded ? computeWaveformPeaks(decoded.samples, 96) : []), [decoded])

  const stopPlayback = () => {
    const active = playbackRef.current
    if (!active) return
    playbackRef.current = null
    try {
      active.source.stop()
    } catch {
      // Already ended.
    }
    if (active.ownCtx) {
      void active.ownCtx.close().catch(() => {})
    }
    setPlaying(false)
  }

  useEffect(() => {
    return () => {
      abortRef.current?.abort()
      stopPlayback()
    }
  }, [])

  const loadFile = async (file: File) => {
    stopPlayback()
    setError(null)
    setStage('decoding')
    try {
      const audio = await decodeAudioToMono(file, context)
      if (audio.durationSec < TONE2VEC_MIN_SECONDS) {
        setDecoded(null)
        setFilename(null)
        setError(
          `Audio clip is too short (${audio.durationSec.toFixed(1)} s). Tone2Vec needs at least ${TONE2VEC_MIN_SECONDS} seconds.`,
        )
        return
      }
      const range = defaultTrimRange(audio.durationSec)
      setDecoded(audio)
      setDiDecoded(null)
      setFilename(file.name)
      setFileKey(`${file.name}:${file.size}:${file.lastModified}`)
      setStartSec(range.startSec)
      setEndSec(range.endSec)
    } catch (err: unknown) {
      setDecoded(null)
      setFilename(null)
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setStage(null)
    }
  }

  const handleTogglePlay = () => {
    if (playing) {
      stopPlayback()
      return
    }
    if (!decoded) return
    const AudioCtx =
      typeof window !== 'undefined'
        ? (window.AudioContext ??
          (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext)
        : undefined
    const ctx = context ?? (AudioCtx ? new AudioCtx() : null)
    if (!ctx) return
    const ownCtx = context ? undefined : ctx

    const startSample = Math.floor(startSec * decoded.sampleRate)
    const endSample = Math.min(decoded.samples.length, Math.ceil(endSec * decoded.sampleRate))
    const slice = decoded.samples.subarray(startSample, endSample)
    if (slice.length === 0) return

    const buf = ctx.createBuffer(1, slice.length, decoded.sampleRate)
    buf.getChannelData(0).set(slice)
    const src = ctx.createBufferSource()
    src.buffer = buf
    src.connect(ctx.destination)
    src.onended = () => {
      if (playbackRef.current?.source === src) {
        playbackRef.current = null
        if (ownCtx) void ownCtx.close().catch(() => {})
        setPlaying(false)
      }
    }
    playbackRef.current = { source: src, ownCtx }
    setPlaying(true)
    src.start()
  }

  const handleStartChange = (nextStart: number) => {
    if (!decoded) return
    const clampedStart = Math.max(
      0,
      Math.min(nextStart, decoded.durationSec - TONE2VEC_MIN_SECONDS),
    )
    let nextEnd = Math.max(endSec, clampedStart + TONE2VEC_MIN_SECONDS)
    if (nextEnd - clampedStart > TONE2VEC_MAX_SECONDS) {
      nextEnd = clampedStart + TONE2VEC_MAX_SECONDS
    }
    setStartSec(clampedStart)
    setEndSec(Math.min(decoded.durationSec, nextEnd))
  }

  const handleEndChange = (nextEnd: number) => {
    if (!decoded) return
    const clampedEnd = Math.min(decoded.durationSec, Math.max(nextEnd, TONE2VEC_MIN_SECONDS))
    let nextStart = Math.min(startSec, clampedEnd - TONE2VEC_MIN_SECONDS)
    if (clampedEnd - nextStart > TONE2VEC_MAX_SECONDS) {
      nextStart = clampedEnd - TONE2VEC_MAX_SECONDS
    }
    setStartSec(Math.max(0, nextStart))
    setEndSec(clampedEnd)
  }

  const handleSearch = async () => {
    if (!decoded || !filename) return
    stopPlayback()
    setError(null)
    const controller = new AbortController()
    abortRef.current = controller

    const cacheKey = `${fileKey}:${startSec.toFixed(2)}:${endSec.toFixed(2)}`
    try {
      let embedding = embeddingCacheRef.current.get(cacheKey)
      if (!embedding) {
        setStage('preparing')
        const prepared = prepareTone2VecWav(decoded, { startSec, endSec })
        const preparedDi =
          diDecoded && diDecoded.durationSec >= endSec
            ? prepareTone2VecWav(diDecoded, { startSec, endSec })
            : null
        embedding = await embedAudioWav(prepared.blob, filename, {
          diWavBlob: preparedDi?.blob,
          signal: controller.signal,
          onStage: (s) => setStage(s),
        })
        embeddingCacheRef.current.set(cacheKey, embedding)
      }

      setStage('searching')
      const res = await apiFindSimilarModels(
        {
          embedding,
          limit: SIMILAR_LIMIT,
          ...(gear ? { gear: [gear] } : {}),
        },
        controller.signal,
      )
      onResults({
        filename,
        startSec,
        endSec,
        embedding,
        matches: res.data,
      })
    } catch (err: unknown) {
      if (controller.signal.aborted) return
      const message = err instanceof Error ? err.message : String(err)
      if (message === NOT_AUTHENTICATED) {
        onNeedsConnect()
      } else {
        setError(message)
      }
    } finally {
      if (abortRef.current === controller) {
        abortRef.current = null
        setStage(null)
      }
    }
  }

  const handleCancel = () => {
    abortRef.current?.abort()
    abortRef.current = null
    setStage(null)
  }

  const busy = stage !== null
  const selectionSec = Math.max(0, endSec - startSec)
  const startPct = decoded && decoded.durationSec > 0 ? (startSec / decoded.durationSec) * 100 : 0
  const endPct = decoded && decoded.durationSec > 0 ? (endSec / decoded.durationSec) * 100 : 100

  return (
    <section className={styles.panel} aria-label="Search by Audio">
      <div className={styles.header}>
        <div className={styles.titleGroup}>
          <span className={styles.title}>Search by Audio · Tone2Vec</span>
          <p className={styles.subtitle}>
            Drop an isolated guitar or bass recording (2–30 s works best) to find matching NAM A2
            captures.
          </p>
        </div>
        <OutlineButton onClick={onClose} aria-label="Close Search by Audio" disabled={busy}>
          <CloseIcon size={14} />
        </OutlineButton>
      </div>

      <input
        ref={fileInputRef}
        type="file"
        accept="audio/*,.wav,.mp3,.flac,.m4a,.ogg"
        className={styles.fileInput}
        aria-label="Choose audio file"
        onChange={(e) => {
          const file = e.target.files?.[0]
          e.target.value = ''
          if (file) void loadFile(file)
        }}
      />

      {!decoded && (
        <div
          role="button"
          tabIndex={0}
          className={`${styles.dropzone} ${dragging ? styles.dropzoneDragging : ''}`}
          onClick={() => fileInputRef.current?.click()}
          onKeyDown={(e) => {
            if (e.key === 'Enter' || e.key === ' ') {
              e.preventDefault()
              fileInputRef.current?.click()
            }
          }}
          onDragOver={(e) => {
            e.preventDefault()
            setDragging(true)
          }}
          onDragLeave={() => setDragging(false)}
          onDrop={(e) => {
            e.preventDefault()
            setDragging(false)
            const file = e.dataTransfer.files?.[0]
            if (file) void loadFile(file)
          }}
        >
          <p className={styles.dropzoneText}>Drop an audio clip here or click to browse</p>
          <p className={styles.dropzoneHint}>WAV, MP3, FLAC, M4A, or OGG · 2–60 seconds</p>
        </div>
      )}

      {decoded && filename && (
        <>
          <div className={styles.clipHeader}>
            <span className={styles.clipName} title={filename}>
              {filename}
            </span>
            <span className={styles.clipMeta}>
              Selected {formatTime(selectionSec)} of {formatTime(decoded.durationSec)}
              {diDecoded ? ' · DI track attached' : ''}
            </span>
          </div>

          <div className={styles.waveformWrap} aria-hidden="true">
            <svg className={styles.waveformSvg} viewBox="0 0 100 40" preserveAspectRatio="none">
              {peaks.map((peak, i) => {
                const x = (i / Math.max(1, peaks.length)) * 100
                const w = 100 / Math.max(1, peaks.length)
                const h = Math.max(2, peak * 34)
                const y = (40 - h) / 2
                const inSelection = x + w >= startPct && x <= endPct
                return (
                  <rect
                    key={i}
                    x={x + 0.15}
                    y={y}
                    width={Math.max(0.4, w - 0.3)}
                    height={h}
                    rx={0.3}
                    fill={inSelection ? 'var(--ink-1)' : 'var(--seam-strong)'}
                  />
                )
              })}
              <rect
                x={startPct}
                y={0}
                width={Math.max(0.4, endPct - startPct)}
                height={40}
                fill="var(--ink-1)"
                fillOpacity={0.1}
              />
            </svg>
          </div>

          {decoded.durationSec > TONE2VEC_MIN_SECONDS + 0.5 && (
            <div className={styles.trimControls}>
              <label className={styles.trimField}>
                <span className={styles.trimLabel}>
                  <span>Start</span>
                  <span>{formatTime(startSec)}</span>
                </span>
                <input
                  type="range"
                  className={styles.rangeInput}
                  min={0}
                  max={Math.max(0, decoded.durationSec - TONE2VEC_MIN_SECONDS)}
                  step={0.1}
                  value={startSec}
                  disabled={busy}
                  onChange={(e) => handleStartChange(Number(e.target.value))}
                />
              </label>
              <label className={styles.trimField}>
                <span className={styles.trimLabel}>
                  <span>End</span>
                  <span>{formatTime(endSec)}</span>
                </span>
                <input
                  type="range"
                  className={styles.rangeInput}
                  min={TONE2VEC_MIN_SECONDS}
                  max={decoded.durationSec}
                  step={0.1}
                  value={endSec}
                  disabled={busy}
                  onChange={(e) => handleEndChange(Number(e.target.value))}
                />
              </label>
            </div>
          )}

          <div className={styles.actions}>
            <div className={styles.actionGroup}>
              <HardwareButton
                size="small"
                icon={playing ? <PauseIcon size={12} /> : <PlayIcon size={12} />}
                label={playing ? 'Stop' : 'Preview'}
                disabled={busy}
                onClick={handleTogglePlay}
              />
              <OutlineButton disabled={busy} onClick={() => fileInputRef.current?.click()}>
                Change file
              </OutlineButton>
            </div>
            <HardwareButton
              variant="accent"
              label="Find matching tones"
              loading={busy}
              onClick={() => void handleSearch()}
            />
          </div>

          <p className={styles.privacyNote}>
            The selected clip is uploaded to TONE3000 to compute its tone vector.
          </p>
        </>
      )}

      {busy && stage && (
        <div className={styles.statusRow} role="status" aria-live="polite">
          <Spinner size="small" />
          <span className={styles.statusText}>{STAGE_LABELS[stage]}</span>
          <OutlineButton onClick={handleCancel}>Cancel</OutlineButton>
        </div>
      )}

      {error && (
        <p className={styles.error} role="alert">
          {error}
        </p>
      )}
    </section>
  )
}
