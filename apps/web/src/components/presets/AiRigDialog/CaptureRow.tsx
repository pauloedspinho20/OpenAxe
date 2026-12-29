import type { ReactNode } from 'react'
import type { CaptureCandidate, CaptureSource } from '../../../ai/captureCandidates'
import styles from './AiRigDialog.module.css'

const SOURCES: Record<CaptureSource, string> = {
  library: 'Your library',
  starter: 'Starter rig',
  account: 'Your TONE3000 account',
  tone3000: 'TONE3000',
}

export interface CaptureRowProps {
  candidate: CaptureCandidate
  /** What it is for, where the list covers several blocks. */
  purpose?: string | undefined
  children?: ReactNode
}

/** A capture in a list: picture, name, creator, license and where it comes from. */
export function CaptureRow({ candidate, purpose, children }: CaptureRowProps) {
  const { name, creator, license, imageUrl, url, source } = candidate
  return (
    <li className={styles.result}>
      {imageUrl ? (
        <img src={imageUrl} alt="" className={styles.picture} loading="lazy" draggable={false} />
      ) : (
        <span className={styles.picture} aria-hidden="true" />
      )}
      <span className={styles.resultText}>
        {url ? (
          <a href={url} target="_blank" rel="noreferrer">
            {name}
          </a>
        ) : (
          <span>{name}</span>
        )}
        <span className={styles.meta}>
          {[creator && `by ${creator}`, license?.toUpperCase(), SOURCES[source]]
            .filter(Boolean)
            .join(' · ')}
        </span>
        {purpose && <span className={styles.meta}>{purpose}</span>}
      </span>
      {children}
    </li>
  )
}
