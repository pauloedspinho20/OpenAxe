import type { LoadingStateProps } from '@openaxe/ui'
import type { FactoryDownloadProgress } from '../factory/factoryDownload'
import type { AccountImportProgress } from './accountImport'

export interface CancellableWork {
  /** Cancel was pressed; the file being downloaded finishes first. */
  stopping: boolean
  onCancel: () => void
}

function cancellable({ stopping, onCancel }: CancellableWork, state: LoadingStateProps) {
  return stopping ? { ...state, message: 'Stopping after this file' } : { ...state, onCancel }
}

/** What an account import is doing, in one line. */
export function describeAccountImport(progress: AccountImportProgress | null): string {
  if (!progress) return 'Reading your TONE3000 account'
  return progress.status === 'fetching_models'
    ? `Finding the files of ${progress.toneTitle}`
    : `Downloading ${progress.toneTitle}`
}

/** Where an account import is, e.g. "Tone 2 of 14, file 1 of 3". */
export function accountImportCount({ currentTone, totalTones, file }: AccountImportProgress) {
  const files = file && file.total > 1 ? `, file ${file.current} of ${file.total}` : ''
  return `Tone ${currentTone} of ${totalTones}${files}`
}

export function accountImportLoading(
  progress: AccountImportProgress | null,
  work: CancellableWork,
): LoadingStateProps {
  return cancellable(work, {
    message: describeAccountImport(progress),
    ...(progress && {
      detail: accountImportCount(progress),
      progress:
        (progress.currentTone -
          1 +
          (progress.file ? (progress.file.current - 1) / progress.file.total : 0)) /
        progress.totalTones,
    }),
  })
}

export function describeFactoryDownload(progress: FactoryDownloadProgress | null): string {
  if (!progress) return 'Starting the download'
  // Everything is here; only the presets are left to make.
  if (progress.done === progress.total) return 'Adding the starter presets'
  return `Downloading ${progress.name}`
}

export function factoryDownloadLoading(
  progress: FactoryDownloadProgress | null,
  work: CancellableWork,
): LoadingStateProps {
  const message = describeFactoryDownload(progress)
  if (!progress || progress.done === progress.total) return { message }
  return cancellable(work, {
    message,
    detail: `${progress.done} of ${progress.total} files`,
    progress: progress.done / progress.total,
  })
}
