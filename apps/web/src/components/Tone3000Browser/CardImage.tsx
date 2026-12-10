import { useState } from 'react'
import styles from './Tone3000Browser.module.css'

/**
 * A catalog card's cover image: a spinner shows until this card's own image
 * has loaded (or failed), then the image fades in. Each card reveals itself
 * independently instead of a whole row popping in together.
 */
export function CardImage({ src }: { src: string }) {
  // Callers key this by src, so a new image gets fresh state.
  const [settled, setSettled] = useState(false)

  return (
    <>
      <img
        // A cached image may already be complete before its load event fires.
        ref={(img) => {
          if (img?.complete && img.naturalWidth > 0) setSettled(true)
        }}
        src={src}
        alt=""
        className={`${styles.cardImage} ${settled ? '' : styles.cardImagePending}`}
        loading="lazy"
        draggable={false}
        onLoad={() => setSettled(true)}
        onError={() => setSettled(true)}
      />
      {!settled && (
        <span className={styles.cardImageSpinner} role="status" aria-label="Loading image">
          <span className={styles.spinner} />
        </span>
      )}
    </>
  )
}
