import styles from './Spinner.module.css'

export interface SpinnerProps {
  size?: 'small' | 'medium' | 'large' | undefined
  /** Announced to screen readers. Leave out when text next to the spinner already says it. */
  label?: string | undefined
  className?: string | undefined
}

/** The app's one spinner. Takes the text colour around it; with reduced motion it fades instead of turning. */
export function Spinner({ size = 'medium', label, className }: SpinnerProps) {
  return (
    <span
      className={[styles.spinner, styles[size], className].filter(Boolean).join(' ')}
      {...(label ? { role: 'status', 'aria-label': label } : { 'aria-hidden': true })}
    />
  )
}
