import { type ReactNode, useEffect, useState } from 'react'
import { HardwareButton } from '@openaxe/ui'
import {
  deleteChannelCopy,
  deleteOldPresets,
  hasOldPresets,
  loadChannelReport,
  loadMoveReport,
  readChannelCopy,
  restoreChannelCopy,
  restoreOldPresets,
} from '../../../../presets/move/movePresets'
import { buildDataBundle, downloadDataBundle, type OldCopy } from '../../../../settings/dataBundle'
import { usePresetBankStore } from '../../../../state/presetBankStore'
import { ChannelReportDialog, MoveReportDialog } from '../../../presets/MoveReport/MoveReportDialog'
import styles from '../SettingsDialog.module.css'
import { PanelMessages } from './PanelMessages'

interface Copy {
  copy: OldCopy
  title: string
  about: string
  fileName: string
  restoreWarning: string
  deleteWarning: string
  /** Whether it is still there, and the report of the move that made it. */
  load: () => Promise<{ kept: boolean; report: ((onClose: () => void) => ReactNode) | null }>
  restore: () => Promise<void>
  remove: () => Promise<void>
}

const FROM_BEFORE_SCENES: Copy = {
  copy: 'scenes',
  title: 'Presets from before 8 scenes',
  about:
    'Your presets, scenes and MIDI mappings as they were before the update. They are kept until you delete them.',
  fileName: 'openaxe-old-presets',
  restoreWarning:
    'This replaces all presets, scenes and MIDI mappings you have now with a new conversion of the old copy, then reloads the app. Changes made since the update are lost, so export them first if you want to keep them.',
  deleteWarning:
    'This permanently deletes the old copy. Your current presets stay. An older OpenAxe desktop app or plugin on this computer uses the old copy too, and would lose its presets. This cannot be undone.',
  load: async () => {
    const [kept, stored] = await Promise.all([hasOldPresets(), loadMoveReport()])
    const report = stored?.report
    return {
      kept,
      report: report ? (onClose) => <MoveReportDialog report={report} onClose={onClose} /> : null,
    }
  },
  restore: restoreOldPresets,
  remove: deleteOldPresets,
}

const FROM_BEFORE_CHANNELS: Copy = {
  copy: 'channels',
  title: 'Presets from before channels',
  about:
    'Your presets and MIDI mappings as they were before blocks had channels. They are kept until you delete them.',
  fileName: 'openaxe-presets-before-channels',
  restoreWarning:
    'This converts the old copy again and puts it back in the preset list, with its MIDI mappings, then reloads the app. Changes made to those presets since the update are lost. Presets you made since stay, under Unplaced.',
  deleteWarning:
    'This permanently deletes the old copy. Your current presets stay. This cannot be undone.',
  load: async () => {
    const [kept, stored] = await Promise.all([readChannelCopy(), loadChannelReport()])
    const report = stored?.report
    return {
      kept: kept !== null,
      report: report
        ? (onClose) => <ChannelReportDialog report={report} onClose={onClose} />
        : null,
    }
  },
  restore: restoreChannelCopy,
  remove: deleteChannelCopy,
}

/** The copies kept by the moves to eight scenes (issue #713) and to channels (issue #732). */
export function OldPresetsSection() {
  return (
    <>
      <OldCopySection {...FROM_BEFORE_SCENES} />
      <OldCopySection {...FROM_BEFORE_CHANNELS} />
    </>
  )
}

function OldCopySection(old: Copy) {
  const { copy, title, about, fileName, restoreWarning, deleteWarning, load } = old
  const [kept, setKept] = useState(false)
  const [report, setReport] = useState<((onClose: () => void) => ReactNode) | null>(null)
  const [showReport, setShowReport] = useState(false)
  const [confirming, setConfirming] = useState<'restore' | 'delete' | null>(null)
  const [busy, setBusy] = useState(false)
  const [status, setStatus] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    let cancelled = false
    void load().then((found) => {
      if (cancelled) return
      setKept(found.kept)
      setReport(() => found.report)
    })
    return () => {
      cancelled = true
    }
  }, [load])

  const run = async (work: () => Promise<void>) => {
    setBusy(true)
    setStatus(null)
    setError(null)
    try {
      await work()
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setBusy(false)
      setConfirming(null)
    }
  }

  const restore = () =>
    run(async () => {
      // So a pending save cannot write the current list over the restored one.
      usePresetBankStore.getState().reset()
      await old.restore()
      window.location.reload()
    })
  const remove = () =>
    run(async () => {
      await old.remove()
      setKept(false)
      setStatus('The old copy was deleted.')
    })

  if (!kept && !report && !status) return null
  return (
    <section className={styles.section}>
      <span className={`label ${styles.sectionLabel}`}>{title}</span>
      <p className={styles.sectionHint}>
        {kept ? about : 'The old copy is gone. The report of what moved where is still here.'}
      </p>
      {!confirming && (
        <div className={styles.actions}>
          {report && (
            <HardwareButton
              label="What Moved"
              disabled={busy}
              onClick={() => setShowReport(true)}
            />
          )}
          {kept && (
            <>
              <HardwareButton
                label="Export Old Copy"
                disabled={busy}
                onClick={() =>
                  void run(async () => {
                    downloadDataBundle(await buildDataBundle({ old: copy }), fileName)
                    setStatus('Exported. Older versions of OpenAxe can import this file.')
                  })
                }
              />
              <HardwareButton
                label="Restore"
                disabled={busy}
                onClick={() => setConfirming('restore')}
              />
              <HardwareButton
                label="Delete Old Copy"
                variant="danger"
                disabled={busy}
                onClick={() => setConfirming('delete')}
              />
            </>
          )}
        </div>
      )}
      {confirming && (
        <div className={styles.confirmBox}>
          <p className={styles.confirmText}>
            {confirming === 'restore' ? restoreWarning : deleteWarning}
          </p>
          <div className={styles.actions}>
            <HardwareButton
              label={confirming === 'restore' ? 'Yes, Restore Old Presets' : 'Yes, Delete Old Copy'}
              variant="danger"
              disabled={busy}
              onClick={() => void (confirming === 'restore' ? restore() : remove())}
            />
            <HardwareButton label="Cancel" disabled={busy} onClick={() => setConfirming(null)} />
          </div>
        </div>
      )}
      <PanelMessages status={status} error={error} />
      {showReport && report?.(() => setShowReport(false))}
    </section>
  )
}
