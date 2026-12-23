import type { ReactNode } from 'react'
import type { LooperRig, LooperState, LooperStatus } from '../../engine/looper'
import { useLoopStore } from '../../looper/loopStore'
import styles from './LooperReadout.module.css'
import { useLooperValue } from './useLooperStatus'

const STATE_WORDS: Record<LooperState, string> = {
  empty: 'Empty',
  recording: 'Rec',
  playing: 'Play',
  overdubbing: 'Dub',
  stopped: 'Stop',
  armed: 'Armed',
}

const STATE_NAMES: Record<LooperState, string> = {
  empty: 'empty',
  recording: 'recording',
  playing: 'playing',
  overdubbing: 'overdubbing',
  stopped: 'stopped',
  armed: 'armed, waiting for the bar',
}

/** One shape per state, so that it does not take colour to tell them apart. */
function StateShape({ state }: { state: LooperState }) {
  return (
    <svg viewBox="0 0 16 16" className={styles.shape} aria-hidden="true">
      {state === 'empty' && <circle cx="8" cy="8" r="5.5" className={styles.outline} />}
      {state === 'recording' && <circle cx="8" cy="8" r="6.5" />}
      {state === 'playing' && <path d="M3.5 1.5 14 8 3.5 14.5Z" />}
      {state === 'overdubbing' && (
        <path d="M8 1.5a6.5 6.5 0 1 0 0 13 6.5 6.5 0 0 0 0-13ZM7 4h2v3h3v2H9v3H7V9H4V7h3Z" />
      )}
      {state === 'stopped' && <rect x="2.5" y="2.5" width="11" height="11" />}
      {state === 'armed' && <path d="M3 1.5h3.5v13H3ZM9.5 1.5H13v13H9.5Z" />}
    </svg>
  )
}

export function formatLoopTime(seconds: number): string {
  const whole = Math.max(0, Math.floor(seconds))
  return `${Math.floor(whole / 60)}:${String(whole % 60).padStart(2, '0')}`
}

/** What the time line says: beats to the bar line, how much is left to record, or where the loop is. */
function timeText(status: LooperStatus): string {
  if (status.state === 'empty') return ''
  if (status.state === 'armed') return `In ${status.beatsLeft}`
  if (status.state === 'recording' && status.beatsLeft > 0) return `Ends in ${status.beatsLeft}`
  if (status.state === 'recording') {
    return `${formatLoopTime(Math.ceil(status.maxLength - status.length))} left`
  }
  // A loop under ten seconds needs the tenths to say anything.
  if (status.length < 10) return `${status.position.toFixed(1)} / ${status.length.toFixed(1)} s`
  return `${formatLoopTime(status.position)} / ${formatLoopTime(status.length)}`
}

function describe(status: LooperStatus | null): string {
  if (!status) return ''
  if (status.maxLength === 0) return 'not enough memory for a loop'
  const loop = status.state !== 'recording' && status.length > 0
  return [
    STATE_NAMES[status.state],
    loop && status.offGrid && 'off tempo',
    loop && status.unsaved && 'not saved',
  ]
    .filter(Boolean)
    .join(', ')
}

/** For the accessible name of the card. Renders again with the state only. */
export function useLooperDescription(rig: LooperRig | null): string {
  const state = useLooperValue(rig, describe)
  const note = useLoopStore((s) => {
    if (s.activity?.kind === 'load') return 'loading its loop'
    return s.notice ? 'its linked loop did not load' : null
  })
  return state && note ? `${state}, ${note}` : state
}

interface Props {
  status: LooperStatus
  /** The block is bypassed: the loop runs on, silent. */
  muted?: boolean
  /** A message, between the state and the time. */
  children?: ReactNode
  /** The message in full, as a long one is cut off. */
  title?: string | undefined
}

/** The Looper at a glance, in two rows: state, message and time, then the place in the loop. */
export function LooperReadout({ status, muted = false, children, title }: Props) {
  if (status.maxLength === 0) {
    return (
      <p className={styles.noMemory} role="alert">
        There is not enough free memory for a loop, so the Looper cannot record. Your sound passes
        through unchanged. Close other apps or tabs, then add the Looper again.
      </p>
    )
  }
  const { state } = status
  const span = state === 'recording' ? status.maxLength : status.length
  const progress = span > 0 ? (state === 'recording' ? status.length : status.position) / span : 0
  return (
    <div className={styles.readout} data-state={state} data-muted={muted}>
      <span className={styles.state} role="status">
        <StateShape state={state} />
        {STATE_WORDS[state]}
      </span>
      <span className={styles.message} aria-live="polite" title={title}>
        {children}
      </span>
      <span className={styles.time}>
        {[muted && 'Muted', timeText(status)].filter(Boolean).join(' · ')}
      </span>
      <span className={styles.track} aria-hidden="true">
        <span className={styles.fill} style={{ transform: `scaleX(${Math.min(1, progress)})` }} />
      </span>
    </div>
  )
}
