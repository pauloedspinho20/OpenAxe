import { Led } from '../Led/Led'
import styles from './StatusLed.module.css'

export type Availability = 'live' | 'beta' | 'planned'

export interface StatusLedProps {
  /** Live = lit green, Beta = lit amber, Planned = unlit. */
  status: Availability
  /** What is available, e.g. "macOS". */
  label: string
  /**
   * Spoken after the label so the state isn't carried by colour alone.
   * Defaults to the status name; pass `''` when visible text already says it.
   */
  statusText?: string | undefined
  className?: string | undefined
}

const LED: Record<Availability, { on: boolean; color: 'statusGreen' | 'statusAmber' }> = {
  live: { on: true, color: 'statusGreen' },
  beta: { on: true, color: 'statusAmber' },
  planned: { on: false, color: 'statusGreen' },
}

const STATUS_TEXT: Record<Availability, string> = {
  live: 'available',
  beta: 'beta',
  planned: 'planned',
}

/** An availability light with its label: what ships today, what's in beta, what's planned. */
export function StatusLed({ status, label, statusText, className }: StatusLedProps) {
  const led = LED[status]
  const spoken = statusText ?? STATUS_TEXT[status]
  return (
    <span className={`${styles.statusLed} ${className ?? ''}`} data-status={status}>
      <Led on={led.on} color={led.color} />
      <span className={styles.label}>{label}</span>
      {spoken && <span className={styles.visuallyHidden}>({spoken})</span>}
    </span>
  )
}
