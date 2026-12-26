import { Fragment } from 'react'
import styles from './Kbd.module.css'

export interface KbdProps {
  /** One key, or a combination drawn as separate keycaps joined by `+`. */
  keys: string | readonly string[]
  className?: string | undefined
}

/** A keycap, for keyboard shortcuts in docs and help text. */
export function Kbd({ keys, className }: KbdProps) {
  const list = typeof keys === 'string' ? [keys] : keys
  if (list.length === 1) {
    return <kbd className={`${styles.key} ${className ?? ''}`}>{list[0]}</kbd>
  }
  return (
    <kbd className={`${styles.combo} ${className ?? ''}`}>
      {list.map((key, i) => (
        <Fragment key={`${key}-${i}`}>
          {i > 0 && (
            <span className={styles.plus} aria-hidden="true">
              +
            </span>
          )}
          <kbd className={styles.key}>{key}</kbd>
        </Fragment>
      ))}
    </kbd>
  )
}
