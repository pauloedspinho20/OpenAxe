import type { ReactNode } from 'react'
import { Led } from '../../primitives/Led/Led'
import styles from './Callout.module.css'

export type CalloutVariant = 'note' | 'tip' | 'warning'

export interface CalloutProps {
  variant?: CalloutVariant
  /** Defaults to Note / Tip / Warning. */
  title?: string | undefined
  children: ReactNode
  className?: string | undefined
}

const META: Record<
  CalloutVariant,
  { title: string; color: 'statusGreen' | 'accent' | 'statusAmber' }
> = {
  note: { title: 'Note', color: 'statusGreen' },
  tip: { title: 'Tip', color: 'accent' },
  warning: { title: 'Warning', color: 'statusAmber' },
}

/** A note, tip or warning set apart from the text, with a lit indicator. */
export function Callout({ variant = 'note', title, children, className }: CalloutProps) {
  const meta = META[variant]
  return (
    <aside
      className={`${styles.callout} ${className ?? ''}`}
      data-variant={variant}
      aria-label={title ?? meta.title}
    >
      <p className={styles.title}>
        <Led on color={meta.color} />
        {title ?? meta.title}
      </p>
      <div className={styles.body}>{children}</div>
    </aside>
  )
}
