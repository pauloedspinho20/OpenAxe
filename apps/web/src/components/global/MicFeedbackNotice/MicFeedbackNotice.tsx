import { HardwareButton } from '@openaxe/ui'
import { builtinFeedbackPair } from '@/audio/micFeedbackGuard'
import { useIOStore } from '@/state/ioStore'
import styles from './MicFeedbackNotice.module.css'

export interface MicFeedbackNoticeProps {
  /**
   * `gate`: the power-on screen. There POWER ON itself is the "unmute anyway"
   * (it powers on with the mic live) and Start muted is the safe path (the
   * master mute, lifted from the output rail), so the notice is text only.
   */
  variant?: 'gate' | 'live'
}

/**
 * Built-in mic + speakers notice (issue #422). Renders nothing unless the
 * selected input and output are the computer's own mic and speakers and the
 * user hasn't unmuted that pair in this session. The engines do the muting
 * themselves (see `liveInputGain`); this only explains it and offers the way
 * out.
 */
export function MicFeedbackNotice({ variant = 'live' }: MicFeedbackNoticeProps) {
  const pair = useIOStore(builtinFeedbackPair)
  const acked = useIOStore((s) => pair !== null && s.micFeedbackAckedPairs.includes(pair))
  const acknowledge = useIOStore((s) => s.acknowledgeMicFeedbackPair)

  if (pair === null || acked) return null

  if (variant === 'gate') {
    return (
      <div className={styles.notice} role="status">
        <p className={styles.text}>
          The built-in mic will pick up the speakers and feed back. Use headphones or an audio
          interface, or press Start muted and unmute from the output MUTE button when ready.
        </p>
      </div>
    )
  }

  return (
    <div className={styles.notice} role="status">
      <p className={styles.text}>
        Live input muted: the built-in mic would pick up the speakers and feed back. Use headphones
        or an audio interface, or play a DI take.
      </p>
      <HardwareButton
        size="small"
        label="Unmute anyway"
        ariaLabel="Unmute anyway"
        title="Unmute this mic and these speakers until the app reloads"
        onClick={() => acknowledge(pair)}
      />
    </div>
  )
}
