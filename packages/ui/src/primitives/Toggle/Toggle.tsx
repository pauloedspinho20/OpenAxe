import styles from './Toggle.module.css'

export interface ToggleProps {
  label: string
  checked: boolean
  onChange: (checked: boolean) => void
  disabled?: boolean
  labelPosition?: 'top' | 'left'
}

/** A rocker switch. */
export function Toggle({
  label,
  checked,
  onChange,
  disabled = false,
  labelPosition = 'top',
}: ToggleProps) {
  return (
    <label
      className={`${styles.wrap} ${disabled ? styles.disabled : ''} ${labelPosition === 'left' ? styles.labelLeft : styles.labelTop}`}
    >
      <span className="label">{label}</span>
      <button
        type="button"
        role="switch"
        aria-checked={checked}
        aria-label={label}
        disabled={disabled}
        className={`${styles.track} ${checked ? styles.on : ''}`}
        onClick={() => onChange(!checked)}
      >
        <span className={styles.thumb} />
      </button>
    </label>
  )
}
