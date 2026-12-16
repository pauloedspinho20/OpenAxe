import styles from './CardSkeleton.module.css'

/** Card-shaped placeholder shown while a tone's data is still loading. */
export function CardSkeleton({ as: Tag = 'div' }: { as?: 'div' | 'li' }) {
  return (
    <Tag className={styles.card} aria-hidden="true">
      <span className={`${styles.bone} ${styles.cardImage}`} />
      <span className={styles.cardBody}>
        <span className={`${styles.bone} ${styles.title}`} />
        <span className={`${styles.bone} ${styles.meta}`} />
        <span className={`${styles.bone} ${styles.credit}`} />
      </span>
      <span className={styles.actions}>
        <span className={`${styles.bone} ${styles.iconButton}`} />
        <span className={`${styles.bone} ${styles.button}`} />
      </span>
    </Tag>
  )
}

/** Skeleton over a card's image area until that image has loaded. */
export function ImageSkeleton() {
  return <span className={`${styles.bone} ${styles.image}`} aria-hidden="true" />
}
