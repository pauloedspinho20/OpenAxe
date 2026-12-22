import { useEffect, useState } from 'react'
import { HardwareButton } from '@openaxe/ui'
import { presetScenesEnabled } from '../../../../config/presetScenes'
import {
  deleteOldPresets,
  hasOldPresets,
  loadMoveReport,
  restoreOldPresets,
} from '../../../../presets/move/movePresets'
import type { MoveReport } from '../../../../presets/move/planMove'
import { buildDataBundle, downloadDataBundle } from '../../../../settings/dataBundle'
import { usePresetBankStore } from '../../../../state/presetBankStore'
import { MoveReportDialog } from '../../../presets/MoveReport/MoveReportDialog'
import styles from '../SettingsDialog.module.css'
import { PanelMessages } from './PanelMessages'

/** The copy of the presets from before they held eight scenes (issue #713). */
export function OldPresetsSection() {
  const [kept, setKept] = useState(false)
  const [report, setReport] = useState<MoveReport | null>(null)
  const [showReport, setShowReport] = useState(false)
  const [confirming, setConfirming] = useState<'restore' | 'delete' | null>(null)
  const [busy, setBusy] = useState(false)
  const [status, setStatus] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    if (!presetScenesEnabled()) return
    let cancelled = false
    void Promise.all([hasOldPresets(), loadMoveReport()]).then(([has, stored]) => {
      if (cancelled) return
      setKept(has)
      setReport(stored?.report ?? null)
    })
    return () => {
      cancelled = true
    }
  }, [])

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
      await restoreOldPresets()
      window.location.reload()
    })
  const remove = () =>
    run(async () => {
      await deleteOldPresets()
      setKept(false)
      setStatus('The old copy was deleted.')
    })

  if (!kept && !report && !status) return null
  return (
    <section className={styles.section}>
      <span className={`label ${styles.sectionLabel}`}>Presets from before 8 scenes</span>
      <p className={styles.sectionHint}>
        {kept
          ? 'Your presets, scenes and MIDI mappings as they were before the update. They are kept until you delete them.'
          : 'The old copy is gone. The report of what moved where is still here.'}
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
                    downloadDataBundle(await buildDataBundle({ old: true }), 'openaxe-old-presets')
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
            {confirming === 'restore'
              ? 'This replaces all presets, scenes and MIDI mappings you have now with a new conversion of the old copy, then reloads the app. Changes made since the update are lost, so export them first if you want to keep them.'
              : 'This permanently deletes the old copy. Your current presets stay. An older OpenAxe desktop app or plugin on this computer uses the old copy too, and would lose its presets. This cannot be undone.'}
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
      {showReport && <MoveReportDialog report={report} onClose={() => setShowReport(false)} />}
    </section>
  )
}
