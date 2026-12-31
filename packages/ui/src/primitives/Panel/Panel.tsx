import type { ReactNode } from 'react'
import styles from './Panel.module.css'

export interface PanelProps {
  icon?: ReactNode | undefined
  label?: string | undefined
  /** Emphasized line above `sublabel`, e.g. a model's title above its capture name. */
  subtitle?: string | undefined
  sublabel?: string | undefined
  url?: string | undefined
  labelUrl?: string | undefined
  corner?: ReactNode | undefined
  /** Grey icon and label, for a unit that is switched off. */
  dimmed?: boolean | undefined
  children: ReactNode
  className?: string | undefined
}

/** A rack-module container - the base unit every control group sits in. */
export function Panel({
  icon,
  label,
  subtitle,
  sublabel,
  labelUrl,
  url,
  corner,
  dimmed = false,
  children,
  className,
}: PanelProps) {
  return (
    <section className={`${styles.panel} ${className ?? ''}`}>
      {(icon || label || subtitle || sublabel || corner) && (
        <div
          className={`${styles.header} ${icon ? styles.headerWithIcon : ''} ${subtitle || sublabel ? styles.headerWithCaptions : ''} ${dimmed ? styles.dimmed : ''}`}
        >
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
          {(subtitle || sublabel) && (
            <div className={styles.captions}>
              {subtitle && (
                <span className={styles.subtitle} title={subtitle}>
                  {subtitle}
                </span>
              )}
              {sublabel && (
                <span className={styles.sublabel} title={sublabel}>
                  {sublabel}
                </span>
              )}
            </div>
          )}
          {corner}
        </div>
      )}
      <div className={styles.body}>{children}</div>
    </section>
  )
}
