import { HardwareButton } from '@openaxe/ui'
import { builtinFeedbackPair } from '@/audio/micFeedbackGuard'
import { useIOStore } from '@/state/ioStore'
import styles from './MicFeedbackNotice.module.css'

export interface MicFeedbackNoticeProps {
  /** `gate`: before power-on, so the copy talks about starting muted. */
  variant?: 'gate' | 'live'
}

/**
 * Built-in mic + speakers notice (issue #422). Renders nothing unless the
 * selected input and output are the computer's own mic and speakers and the
 * user hasn't unmuted that pair before. The engines do the muting themselves
 * (see `liveInputGain`); this only explains it and offers the way out.
 */
export function MicFeedbackNotice({ variant = 'live' }: MicFeedbackNoticeProps) {
  const pair = useIOStore(builtinFeedbackPair)
  const acked = useIOStore((s) => pair !== null && s.micFeedbackAckedPairs.includes(pair))
  const acknowledge = useIOStore((s) => s.acknowledgeMicFeedbackPair)

  if (pair === null || acked) return null

  return (
    <div className={styles.notice} role="status">
      <p className={styles.text}>
        {variant === 'gate' ? 'The live input will start muted: ' : 'Live input muted: '}
        the built-in mic would pick up the speakers and feed back. Use headphones or an audio
        interface, or play a DI take.
      </p>
      <HardwareButton
        size="small"
        label="Unmute anyway"
        ariaLabel="Unmute anyway"
        title="Keep this mic and these speakers unmuted from now on"
        onClick={() => acknowledge(pair)}
      />
    </div>
  )
}
