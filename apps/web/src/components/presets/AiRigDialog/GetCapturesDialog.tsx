import { Dialog, HardwareButton } from '@openaxe/ui'
import type { Wanted } from '../../../ai/captureStore'
import { CaptureRow } from './CaptureRow'
import styles from './AiRigDialog.module.css'

export interface GetCapturesDialogProps {
  open: boolean
  wanted: readonly Wanted[]
  /** Blocks for which nothing was found. */
  without: number
  onClose: () => void
  onConfirm: () => void
}

/** Names every capture, its creator and its license before anything is downloaded. */
export function GetCapturesDialog({
  open,
  wanted,
  without,
  onClose,
  onConfirm,
}: GetCapturesDialogProps) {
  return (
    <Dialog
      open={open}
      onClose={onClose}
      title="GET CAPTURES"
      width="min(520px, 94vw)"
      zIndex={345}
      mobilePresentation="sheet"
    >
      <p className={styles.text}>
        The best match for each block. They download through your TONE3000 account, and each stays
        under its creator’s license.
      </p>
      <ul className={styles.results} aria-label="Captures to download">
        {wanted.map(({ capture, candidate }) => (
          <CaptureRow
            key={`${capture.blockId}:${capture.channel}`}
            candidate={candidate}
            purpose={`For: ${capture.match.query}`}
          />
        ))}
      </ul>
      {without > 0 && (
        <p className={styles.text}>
          {without === 1 ? '1 more block has' : `${without} more blocks have`} no match yet. Click{' '}
          {without === 1 ? 'it' : 'them'} in the rig to search with other words.
        </p>
      )}
      <div className={styles.footer}>
        <HardwareButton label="Cancel" onClick={onClose} />
        <HardwareButton
          className={styles.primary}
          variant="accent"
          label={`Download ${wanted.length}`}
          onClick={onConfirm}
        />
      </div>
    </Dialog>
  )
}
