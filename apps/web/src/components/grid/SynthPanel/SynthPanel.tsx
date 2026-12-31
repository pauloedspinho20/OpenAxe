import { useEffect, useState } from 'react'
import { Led } from '@openaxe/ui'
import type { SynthTracking } from '../../../engine/RigWorkletNode'
import { frequencyToNoteFallback } from '../../../tuner/noteUtils'
import styles from './SynthPanel.module.css'

/** The slice of a rig the readout needs (GraphRig on the web, NativeGraphRig on desktop and in the plugin). */
export interface SynthTrackingRig {
  getSynthTracking(blockId: string): Promise<SynthTracking | null>
}

/** ~30 fps: quick enough to follow a bend, cheap enough to leave open. */
export const SYNTH_TRACKING_POLL_MS = 33

interface Props {
  /** Poll only while true (the dialog is open), so a closed panel costs nothing. */
  active: boolean
  blockId: string
  rig: SynthTrackingRig
}

/**
 * What the Synth's pitch tracker hears (#595): the note and how far off
 * it is, the tracker's confidence, and a gate light that is on while a note
 * plays. Lets a player check the tracker follows their instrument before
 * blaming the synth's sound.
 */
export function SynthPanel({ active, blockId, rig }: Props) {
  const [tracking, setTracking] = useState<SynthTracking | null>(null)

  useEffect(() => {
    if (!active) return
    let cancelled = false
    let timer: ReturnType<typeof setTimeout> | undefined
    // Chained rather than setInterval, so a slow reply never stacks requests.
    const poll = async () => {
      const next = await rig.getSynthTracking(blockId).catch(() => null)
      if (cancelled) return
      setTracking(next)
      timer = setTimeout(() => void poll(), SYNTH_TRACKING_POLL_MS)
    }
    void poll()
    return () => {
      cancelled = true
      if (timer !== undefined) clearTimeout(timer)
    }
  }, [active, blockId, rig])

  const hz = tracking?.hz ?? 0
  const note = hz > 0 ? frequencyToNoteFallback(hz) : null
  // Confidence only means something alongside a pitch: shown with the note.
  const confidence = Math.round((tracking?.confidence ?? 0) * 100)
  const cents = note
    ? `${note.cents > 0 ? '+' : note.cents < 0 ? '−' : '±'}${Math.abs(note.cents)}¢`
    : '—'

  return (
    <div className={styles.readout} role="status" aria-label="Pitch tracking">
      <div className={styles.heard}>
        <div className={styles.note} aria-label="Tracked note">
          {note ? (
            <>
              {note.name}
              <span className={styles.octave}>{note.octave}</span>
            </>
          ) : (
            '—'
          )}
        </div>
        <Led on={tracking?.gate ?? false} label="Gate" />
      </div>
      <dl className={styles.stats}>
        <div>
          <dt className="label">Cents</dt>
          <dd>{cents}</dd>
        </div>
        <div>
          <dt className="label">Hz</dt>
          <dd>{hz > 0 ? hz.toFixed(1) : '—'}</dd>
        </div>
        <div>
          <dt className="label">Confidence</dt>
          <dd>{note ? `${confidence}%` : '—'}</dd>
        </div>
      </dl>
    </div>
  )
}
