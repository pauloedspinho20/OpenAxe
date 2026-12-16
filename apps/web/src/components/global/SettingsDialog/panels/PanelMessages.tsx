import styles from '../SettingsDialog.module.css'

/**
 * A panel's own result line. Each settings panel reports next to the control
 * that produced the message, so a result never lands in a section (or, once
 * the dialog has tabs, a tab) the user is not looking at.
 */
export function PanelMessages({
  status,
  error,
}: {
  status?: string | null | undefined
  error?: string | null | undefined
}) {
  return (
    <>
      {status && <p className={styles.statusText}>{status}</p>}
      {error && <p className={styles.errorText}>{error}</p>}
    </>
  )
}
