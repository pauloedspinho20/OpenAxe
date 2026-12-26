import type { ReactNode } from 'react'
import { Led } from '../../primitives/Led/Led'
import { StatusLed, type Availability } from '../../primitives/StatusLed/StatusLed'
import { Screws } from '../Screws/Screws'
import styles from './RackCard.module.css'

export interface RackCardProps {
  title: string
  /** Small label above the title, e.g. the view's name. */
  eyebrow?: string | undefined
  /** Makes the whole card a link (through the title, so it reads as one link). */
  href?: string | undefined
  /** Heading level of the title in the page outline. */
  headingLevel?: 2 | 3 | 4
  /** Shows an availability light in the title row. */
  status?: Availability | undefined
  /** Text beside the status light; defaults to Live / Beta / Planned. */
  statusLabel?: string | undefined
  /** Image or screenshot on top of the card. */
  media?: ReactNode
  /** Links or actions under the body; they stay clickable above the card link. */
  footer?: ReactNode
  /** Draws the corner screws. */
  screws?: boolean
  children?: ReactNode
  className?: string | undefined
}

const STATUS_LABEL: Record<Availability, string> = {
  live: 'Live',
  beta: 'Beta',
  planned: 'Planned',
}

/** A rack module as a content card: chassis, screws, a power light and a title row. */
export function RackCard({
  title,
  eyebrow,
  href,
  headingLevel = 3,
  status,
  statusLabel,
  media,
  footer,
  screws = true,
  children,
  className,
}: RackCardProps) {
  const Heading = `h${headingLevel}` as const
  return (
    <article
      className={`${styles.card} ${href ? styles.linked : ''} ${className ?? ''}`}
      data-status={status}
    >
      {screws && <Screws />}
      {media && <div className={styles.media}>{media}</div>}
      <div className={styles.head}>
        <div className={styles.titles}>
          {eyebrow && (
            <span className={styles.eyebrow}>
              <Led on color="accent" />
              {eyebrow}
            </span>
          )}
          <Heading className={styles.title}>
            {href ? (
              <a className={styles.link} href={href}>
                {title}
              </a>
            ) : (
              title
            )}
          </Heading>
        </div>
        {status && (
          <StatusLed status={status} label={statusLabel ?? STATUS_LABEL[status]} statusText="" />
        )}
      </div>
      {children && <div className={styles.body}>{children}</div>}
      {footer && <div className={styles.footer}>{footer}</div>}
    </article>
  )
}
