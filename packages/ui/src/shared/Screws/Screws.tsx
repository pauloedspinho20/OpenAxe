import styles from './Screws.module.css'

/**
 * Four panel screws in the corners of the nearest positioned ancestor.
 * Decorative only. Internal to the kit: RackCard and ScreenshotFrame use it.
 */
export function Screws() {
  return (
    <>
      <span className={`${styles.screw} ${styles.tl}`} aria-hidden="true" />
      <span className={`${styles.screw} ${styles.tr}`} aria-hidden="true" />
      <span className={`${styles.screw} ${styles.bl}`} aria-hidden="true" />
      <span className={`${styles.screw} ${styles.br}`} aria-hidden="true" />
    </>
  )
}
