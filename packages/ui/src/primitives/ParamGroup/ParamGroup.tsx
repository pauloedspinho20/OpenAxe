import type { ReactNode } from 'react'
import styles from './ParamGroup.module.css'

export interface ParamGroupProps {
  /** Shown above the controls and names the group, so the controls' own labels can stay short. */
  label: string
  /** Nothing in the group can be used: fades the label to match its controls. */
  disabled?: boolean | undefined
  children: ReactNode
  className?: string | undefined
}

/** A recessed inner panel around related controls, such as one mixer channel or one EQ band. */
export function ParamGroup({ label, disabled = false, children, className }: ParamGroupProps) {
  return (
    <div
      role="group"
      aria-label={label}
      className={`${styles.group} ${disabled ? styles.disabled : ''} ${className ?? ''}`}
    >
      <span className={styles.label} title={label} aria-hidden="true">
        {label}
      </span>
      {children}
    </div>
  )
}
