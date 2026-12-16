import type { ReactNode } from 'react'
import styles from './Panel.module.css'

export interface PanelProps {
  icon?: ReactNode | undefined
  label?: string | undefined
  sublabel?: string | undefined
  url?: string | undefined
  labelUrl?: string | undefined
  corner?: ReactNode | undefined
  children: ReactNode
  className?: string | undefined
}

/** A rack-module container - the base unit every control group sits in. */
export function Panel({
  icon,
  label,
  sublabel,
  labelUrl,
  url,
  corner,
  children,
  className,
}: PanelProps) {
  return (
    <section className={`${styles.panel} ${className ?? ''}`}>
      {(icon || label || sublabel || corner) && (
        <div className={`${styles.header} ${icon ? styles.headerWithIcon : ''}`}>
          <div className={`${styles.labelContainer} ${icon ? styles.labelContainerWithIcon : ''}`}>
            {icon && (
              <span className={styles.icon} aria-hidden="true">
                {icon}
              </span>
            )}
            {label && <span className={styles.label}>{label}</span>}

            {url && labelUrl && (
              <span className="label">
                By{' '}
                <a href={url} target="_blank">
                  {labelUrl}
                </a>
              </span>
            )}
          </div>
          {sublabel && (
            <span className={styles.sublabel} title={sublabel}>
              {sublabel}
            </span>
          )}
          {corner}
        </div>
      )}
      <div className={styles.body}>{children}</div>
    </section>
  )
}
