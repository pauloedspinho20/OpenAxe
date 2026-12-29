import { useEffect, useRef, useState } from 'react'
import {
  buildDataBundle,
  clearAssetCache,
  deleteAllData,
  downloadDataBundle,
  getAssetCacheStats,
  importDataBundle,
  readDataBundleFromFile,
  type DataBundle,
} from '../../../../settings/dataBundle'
import { HardwareButton, HardwareSwitch, Spinner } from '@openaxe/ui'
import { AI_MODEL_OPTIONS, RETIRED_AI_MODEL } from '../../../../ai/backend'
import { useAiRigStore } from '../../../../ai/aiStore'
import { PanelMessages } from './PanelMessages'
import styles from '../SettingsDialog.module.css'

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
}

const errorText = (err: unknown) => (err instanceof Error ? err.message : String(err))

/**
 * The model/IR cache and whole-app backup: export, import, delete.
 *
 * `cacheVersion` changes whenever something else in Settings adds cached
 * files (a Tone3000 download), so the count here is re-read rather than stale.
 */
export function StoragePanel({ cacheVersion }: { cacheVersion: number }) {
  const [busy, setBusy] = useState<'cache' | 'ai-cache' | 'export' | 'import' | 'delete' | null>(
    null,
  )
  const [cacheStats, setCacheStats] = useState<{ count: number; bytes: number } | null>(null)
  const [cacheStatus, setCacheStatus] = useState<string | null>(null)
  const [cacheError, setCacheError] = useState<string | null>(null)
  const [aiCacheStatus, setAiCacheStatus] = useState<string | null>(null)
  const [aiCacheError, setAiCacheError] = useState<string | null>(null)
  const aiCachedByTier = useAiRigStore((s) => s.cachedByTier)
  const refreshAiCacheStatus = useAiRigStore((s) => s.refreshCacheStatus)
  const deleteCachedAiModel = useAiRigStore((s) => s.deleteCachedModel)
  const retiredAiModelCached = useAiRigStore((s) => s.retiredModelCached)
  const deleteRetiredAiModel = useAiRigStore((s) => s.deleteRetiredModel)
  const [dataStatus, setDataStatus] = useState<string | null>(null)
  const [dataError, setDataError] = useState<string | null>(null)
  const [importPreview, setImportPreview] = useState<DataBundle | null>(null)
  const [deleteConfirming, setDeleteConfirming] = useState(false)
  const [signOutOnDelete, setSignOutOnDelete] = useState(false)
  const fileInputRef = useRef<HTMLInputElement>(null)

  useEffect(() => {
    let cancelled = false
    void getAssetCacheStats().then((stats) => {
      if (!cancelled) setCacheStats(stats)
    })
    void refreshAiCacheStatus()
    return () => {
      cancelled = true
    }
  }, [cacheVersion, refreshAiCacheStatus])

  const cachedAiTiers = AI_MODEL_OPTIONS.filter((opt) => aiCachedByTier[opt.tier])
  const cachedAiModels = [...cachedAiTiers, ...(retiredAiModelCached ? [RETIRED_AI_MODEL] : [])]

  const handleClearAiCache = async () => {
    setBusy('ai-cache')
    setAiCacheStatus(null)
    setAiCacheError(null)
    try {
      for (const opt of cachedAiTiers) {
        await deleteCachedAiModel(opt.tier)
      }
      if (retiredAiModelCached) await deleteRetiredAiModel()
      setAiCacheStatus('Local AI model cache cleared.')
    } catch (err) {
      setAiCacheError(errorText(err))
    } finally {
      setBusy(null)
    }
  }

  const handleClearCache = async () => {
    setBusy('cache')
    setCacheStatus(null)
    setCacheError(null)
    try {
      await clearAssetCache()
      setCacheStats(await getAssetCacheStats())
      setCacheStatus('Cache cleared.')
    } catch (err) {
      setCacheError(errorText(err))
    } finally {
      setBusy(null)
    }
  }

  const handleExport = async () => {
    setBusy('export')
    setDataStatus(null)
    setDataError(null)
    try {
      const bundle = await buildDataBundle()
      downloadDataBundle(bundle)
      setDataStatus(
        `Exported ${bundle.presets.length} preset(s), ${bundle.library.length} library entr${bundle.library.length === 1 ? 'y' : 'ies'}, ${bundle.assets.length} cached file(s).`,
      )
    } catch (err) {
      setDataError(errorText(err))
    } finally {
      setBusy(null)
    }
  }

  const handlePickImportFile = async (file: File) => {
    setBusy('import')
    setDataStatus(null)
    setDataError(null)
    try {
      setImportPreview(await readDataBundleFromFile(file))
    } catch (err) {
      setDataError(errorText(err))
    } finally {
      setBusy(null)
    }
  }

  const handleConfirmImport = async () => {
    if (!importPreview) return
    setBusy('import')
    setDataError(null)
    try {
      await importDataBundle(importPreview)
      window.location.reload()
    } catch (err) {
      setDataError(errorText(err))
      setBusy(null)
    }
  }

  const handleConfirmDelete = async () => {
    setBusy('delete')
    setDataError(null)
    try {
      await deleteAllData({ signOutTone3000: signOutOnDelete })
      window.location.reload()
    } catch (err) {
      setDataError(errorText(err))
      setBusy(null)
    }
  }

  return (
    <>
      <section className={styles.section}>
        <span className={`label ${styles.sectionLabel}`}>Model/IR Cache</span>
        <div className={styles.row}>
          <p className={styles.sectionHint}>
            {cacheStats ? (
              `${cacheStats.count} file(s), ${formatBytes(cacheStats.bytes)} cached locally.`
            ) : (
              <Spinner size="small" label="Counting cached files" />
            )}
          </p>
          <HardwareButton
            label="Clear Cache"
            loading={busy === 'cache'}
            disabled={!cacheStats?.count}
            onClick={() => void handleClearCache()}
            title="Removes downloaded model/IR files - your library list and presets are unaffected, but re-loading them will re-download"
          />
        </div>
        <PanelMessages status={cacheStatus} error={cacheError} />
      </section>

      <section className={styles.section}>
        <span className={`label ${styles.sectionLabel}`}>Local AI Model Cache</span>
        <div className={styles.row}>
          <p className={styles.sectionHint}>
            {cachedAiModels.length > 0
              ? `Cached: ${cachedAiModels.map((m) => `${m.label} (${m.sizeLabel})`).join(', ')}.`
              : 'No local AI rig builder models cached.'}
          </p>
          <HardwareButton
            label="Clear AI Cache"
            loading={busy === 'ai-cache'}
            disabled={cachedAiModels.length === 0}
            onClick={() => void handleClearAiCache()}
            title="Removes cached WebGPU AI model weights from browser storage"
          />
        </div>
        <PanelMessages status={aiCacheStatus} error={aiCacheError} />
      </section>

      <section className={styles.section} data-tour="settings-backup">
        <span className={`label ${styles.sectionLabel}`}>User Data</span>
        <p className={styles.sectionHint}>
          Presets, scenes, MIDI mappings, your Tone3000 library, and cached model/IR files -
          everything this app stores on this device. Saved loops, DI recordings and media files are
          not in the exported backup; export the loops you want to keep from the Looper. Importing a
          backup leaves them as they are.
        </p>

        <div className={styles.actions}>
          {!deleteConfirming && (
            <>
              <HardwareButton
                label="Export"
                loading={busy === 'export'}
                onClick={() => void handleExport()}
              />
              <HardwareButton
                label="Import"
                loading={busy === 'import'}
                onClick={() => fileInputRef.current?.click()}
              />
              <HardwareButton
                label="Delete"
                variant="danger"
                onClick={() => setDeleteConfirming(true)}
              />
              <input
                ref={fileInputRef}
                type="file"
                accept="application/json"
                className="srOnly"
                onChange={(e) => {
                  const file = e.target.files?.[0]
                  if (file) void handlePickImportFile(file)
                  e.target.value = ''
                }}
              />
            </>
          )}
        </div>

        {importPreview && (
          <div className={styles.confirmBox}>
            <p className={styles.confirmText}>
              This backup has {importPreview.presets.length} preset(s),{' '}
              {importPreview.library.length} library entr
              {importPreview.library.length === 1 ? 'y' : 'ies'}, {importPreview.assets.length}{' '}
              cached file(s), from {new Date(importPreview.exportedAt).toLocaleString()}. Importing
              replaces <strong>all</strong> current presets, scenes, MIDI mappings, library, and
              cache, then reloads the app.
            </p>
            <div className={styles.actions}>
              <HardwareButton
                label="Yes, Import & Replace Everything"
                variant="danger"
                loading={busy === 'import'}
                onClick={() => void handleConfirmImport()}
              />
              <HardwareButton
                label="Cancel"
                disabled={busy === 'import'}
                onClick={() => setImportPreview(null)}
              />
            </div>
          </div>
        )}

        {deleteConfirming && (
          <div className={styles.confirmBox}>
            <p className={styles.confirmText}>
              This permanently deletes every preset, scene, MIDI mapping, library entry, saved loop,
              DI recording, media file and cached file on this device, then reloads the app. This
              cannot be undone.
            </p>
            <HardwareSwitch
              label="Also sign out of Tone3000"
              checked={signOutOnDelete}
              onChange={setSignOutOnDelete}
            />
            <div className={styles.actions}>
              <HardwareButton
                label="Yes, Delete Everything"
                variant="danger"
                loading={busy === 'delete'}
                onClick={() => void handleConfirmDelete()}
              />
              <HardwareButton
                label="Cancel"
                disabled={busy === 'delete'}
                onClick={() => setDeleteConfirming(false)}
              />
            </div>
          </div>
        )}

        <PanelMessages status={dataStatus} error={dataError} />
      </section>
    </>
  )
}
