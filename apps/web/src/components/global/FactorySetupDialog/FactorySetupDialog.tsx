import { useRef, useState } from 'react'
import { Dialog, HardwareButton, OutlineButton, Select, type LoadingStateProps } from '@openaxe/ui'
import { useTone3000Auth } from '../../../tone3000/authStore'
import { Tone3000Library } from '../../../tone3000/library'
import {
  downloadFactoryPack,
  type FactoryDownloadProgress,
  type FactoryDownloadSummary,
} from '../../../factory/factoryDownload'
import { FACTORY_PACK } from '../../../factory/factoryPack'
import { STARTER_RIGS, starterRigContents } from '../../../factory/factoryRigs'
import {
  importAccountTones,
  type AccountImportProgress,
  type AccountImportResult,
  type AccountImportScope,
} from '../../../tone3000/accountImport'
import {
  accountImportCount,
  describeAccountImport,
  factoryDownloadLoading,
} from '../../../tone3000/importLoading'
import {
  installOfflineFactorySetup,
  refreshBanks,
  setFactorySetupDone,
} from '../../../factory/factorySetup'
import { importDataBundle, readDataBundleFromFile } from '../../../settings/dataBundle'
import { flushPresetBank } from '../../../state/presetBankStore'
import { useMidiStore } from '../../../state/midiStore'
import { FactoryPackDisclosure } from './FactoryPackDisclosure'
import styles from './FactorySetupDialog.module.css'

export interface FactorySetupDialogProps {
  open: boolean
  /** Called once the user picks a path so the shell stops showing the offer. */
  onDone: () => void
}

const NOT_AUTHENTICATED = 'Not authenticated'

/**
 * First-run setup (issue #536), shown once on a fresh browser after power-on.
 * Purely optional - scenes and presets are already hydrated (empty) by
 * bootstrapFactorySetup, so the app is fully usable offline without logging
 * in or downloading anything. Two steps:
 *  1. Choose: Starter rig (-> step 2), Start empty (persist the empty banks),
 *     Import session (backup file), and under "More options" the offline
 *     FX-only starters and the TONE3000 account-tones import.
 *  2. Review: the full model list (name, creator, gear, license) and a
 *     disclaimer, then an explicit Download button. TONE3000's terms only
 *     allow downloads the user requested, so nothing is fetched before it.
 * Every path completes IN PLACE (no page reload, so the engine stays powered
 * on): it writes the chosen banks to IndexedDB, re-hydrates the stores, and
 * calls onDone. Download failures are surfaced so the user can retry or
 * continue with whatever downloaded.
 */
export function FactorySetupDialog({ open, onDone }: FactorySetupDialogProps) {
  const auth = useTone3000Auth()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [needsConnect, setNeedsConnect] = useState(false)
  const [progress, setProgress] = useState<FactoryDownloadProgress | null>(null)
  /** The starter rig download that is running, and whether Cancel was pressed. */
  const [download, setDownload] = useState<{ abort: AbortController; stopping: boolean } | null>(
    null,
  )
  const [stopped, setStopped] = useState(false)
  /** Restoring a backup. */
  const [restoring, setRestoring] = useState<LoadingStateProps | null>(null)
  const [summary, setSummary] = useState<FactoryDownloadSummary | null>(null)
  const fileInputRef = useRef<HTMLInputElement>(null)
  const [step, setStep] = useState<'choose' | 'review'>('choose')

  // Account-tones bulk import — fully independent of the factory-pack flow
  // (separate busy/progress/summary so the two can run without blocking each other).
  const [accountScope, setAccountScope] = useState<AccountImportScope>('all')
  const [accountBusy, setAccountBusy] = useState(false)
  const [accountProgress, setAccountProgress] = useState<AccountImportProgress | null>(null)
  const [accountSummary, setAccountSummary] = useState<AccountImportResult | null>(null)
  const [accountError, setAccountError] = useState<string | null>(null)
  const [accountNeedsConnect, setAccountNeedsConnect] = useState(false)

  if (!open) return null

  const packEmpty = FACTORY_PACK.models.length === 0
  const offline = typeof navigator !== 'undefined' && !navigator.onLine

  /** Persist the choice and close the dialog in place (no reload -> no PowerGate). */
  const finish = async () => {
    setFactorySetupDone()
    await refreshBanks()
    onDone()
  }

  const handleDownload = async () => {
    setBusy(true)
    setError(null)
    setNeedsConnect(false)
    setSummary(null)
    setStopped(false)
    const abort = new AbortController()
    setDownload({ abort, stopping: false })
    try {
      const result = await downloadFactoryPack(setProgress, undefined, undefined, abort.signal)
      setSummary(result)
      // Auto-close when every model landed; otherwise keep the dialog open so
      // the failures can be seen and retried.
      if (result.failed.length === 0) {
        await finish()
      } else {
        setBusy(false)
      }
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err)
      if (abort.signal.aborted) {
        setStopped(true)
      } else if (message === NOT_AUTHENTICATED) {
        setNeedsConnect(true)
        setError('Downloading the factory pack needs a Tone3000 account connection.')
      } else {
        setError(`Factory pack download failed: ${message}`)
      }
      setBusy(false)
    } finally {
      setProgress(null)
      setDownload(null)
    }
  }

  const handleAccountImport = async () => {
    setAccountBusy(true)
    setAccountError(null)
    setAccountNeedsConnect(false)
    setAccountSummary(null)
    setAccountProgress(null)
    try {
      const result = await importAccountTones({
        scope: accountScope,
        onProgress: (p) => setAccountProgress(p),
      })
      setAccountProgress(null)
      setAccountSummary(result)
      await Tone3000Library.refresh()
      if (result.failed > 0) {
        setAccountError(
          `${result.ok} downloaded, ${result.skipped} already cached, ${result.failed} failed. ${result.errors.slice(0, 3).join('; ')}${result.errors.length > 3 ? '' : ''}`,
        )
      }
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err)
      if (message === NOT_AUTHENTICATED) {
        setAccountNeedsConnect(true)
        setAccountError('Importing your account tones needs a Tone3000 account connection.')
      } else {
        setAccountError(`Account import failed: ${message}`)
      }
    } finally {
      setAccountBusy(false)
    }
  }

  const handleImportFile = async (file: File) => {
    setBusy(true)
    setError(null)
    setRestoring({ message: 'Reading the backup' })
    try {
      const bundle = await readDataBundleFromFile(file)
      setRestoring({ message: 'Restoring your session' })
      await importDataBundle(bundle, (done, total) =>
        setRestoring({
          message: 'Restoring your amps, cabs and pedals',
          detail: `${done} of ${total} files`,
          progress: done / total,
        }),
      )
      setRestoring({ message: 'Loading your presets' })
      // Restore the in-memory stores the backup just replaced, without reloading.
      await refreshBanks()
      await Tone3000Library.refresh()
      useMidiStore.setState({ loaded: false })
      void useMidiStore.getState().loadConfig()
      await finish()
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
      setBusy(false)
    } finally {
      setRestoring(null)
    }
  }

  const handleSkip = async () => {
    setBusy(true)
    setError(null)
    try {
      await installOfflineFactorySetup()
      await finish()
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
      setBusy(false)
    }
  }

  /** No Tone3000 needed: keep the freshly-hydrated empty banks and move on. */
  const handleStartEmpty = async () => {
    // The empty banks were only hydrated in memory - persist them before
    // closing so the next boot sees a real (empty) session.
    flushPresetBank()
    await finish()
  }

  const failedCount = summary?.failed.length ?? 0

  const failuresBlock = failedCount > 0 && (
    <div className={styles.failures}>
      <p className={styles.error}>
        {summary!.downloaded + summary!.skipped} model(s) ready, but {failedCount} failed to
        download{offline ? ' - you appear to be offline' : ''}:
      </p>
      <ul className={styles.failureList}>
        {summary!.failed.map((f) => (
          <li key={f.name}>
            <strong>{f.name}</strong> — {f.error}
          </li>
        ))}
      </ul>
      <div className={styles.actions}>
        <HardwareButton label="Retry" onClick={() => void handleDownload()} disabled={busy} />
        <OutlineButton onClick={() => void finish()} disabled={busy}>
          Continue with what downloaded
        </OutlineButton>
      </div>
    </div>
  )

  return (
    <Dialog
      open
      title={step === 'review' ? 'REVIEW STARTER RIG' : 'GET STARTED'}
      onClose={() => {}}
      width={step === 'choose' ? 'min(860px, 94vw)' : 'min(560px, 94vw)'}
      zIndex={120}
      loading={
        download
          ? factoryDownloadLoading(progress, {
              stopping: download.stopping,
              onCancel: () => {
                download.abort.abort()
                setDownload({ ...download, stopping: true })
              },
            })
          : restoring
      }
      mobilePresentation="sheet"
    >
      <div className={styles.content}>
        {step === 'choose' ? (
          <>
            <p className={styles.copy}>
              Choose how to start. Nothing is downloaded unless you ask for it, and you can change
              everything later.
            </p>

            <div className={styles.options}>
              <div className={styles.option}>
                <h3 className={styles.optionTitle}>Starter rig</h3>
                <p className={styles.hint}>
                  {starterRigContents()} (clean to heavy), ready to play and built from{' '}
                  {FACTORY_PACK.models.length} community captures. You review the full list before
                  anything downloads. Needs a TONE3000 account.
                </p>
                <HardwareButton
                  label="Review starter rig"
                  onClick={() => setStep('review')}
                  disabled={busy || packEmpty}
                />
              </div>

              <div className={styles.option}>
                <h3 className={styles.optionTitle}>Start empty</h3>
                <p className={styles.hint}>
                  A clean slate: no presets and no downloads. No TONE3000 account needed.
                </p>
                <HardwareButton
                  label="Start empty"
                  onClick={() => void handleStartEmpty()}
                  disabled={busy}
                />
              </div>

              <div className={styles.option}>
                <h3 className={styles.optionTitle}>Import session</h3>
                <p className={styles.hint}>Restore a backup file exported from OpenAxe.</p>
                <input
                  ref={fileInputRef}
                  type="file"
                  accept="application/json"
                  className="srOnly"
                  aria-label="Session backup file"
                  onChange={(e) => {
                    const file = e.target.files?.[0]
                    if (file) void handleImportFile(file)
                    e.target.value = ''
                  }}
                />
                <HardwareButton
                  label="Import session"
                  onClick={() => fileInputRef.current?.click()}
                  disabled={busy}
                />
              </div>
            </div>

            <details className={styles.more}>
              <summary className={styles.moreSummary}>More options</summary>
              <div className={styles.actions}>
                <p className={styles.hint}>
                  Effects-only starters: {STARTER_RIGS.length} presets with built-in effects and no
                  amp models. Works fully offline.
                </p>
                <OutlineButton onClick={() => void handleSkip()} disabled={busy}>
                  Use effects-only starters
                </OutlineButton>

                <p className={styles.hint} style={{ marginTop: 8 }}>
                  Or import your own TONE3000 account tones (downloaded, favorites or created) into
                  the local library.
                </p>
                {auth.status !== 'connected' ? (
                  <OutlineButton onClick={() => void auth.connect()} disabled={accountBusy}>
                    Connect TONE3000
                  </OutlineButton>
                ) : (
                  <div className={styles.accountRow}>
                    <Select
                      value={accountScope}
                      onChange={(e) => setAccountScope(e.target.value as AccountImportScope)}
                      aria-label="Account tones scope"
                      disabled={accountBusy}
                      style={{ flex: 1 }}
                    >
                      <option value="all">All</option>
                      <option value="downloaded">Downloaded</option>
                      <option value="favorited">Favorited</option>
                      <option value="created">My models</option>
                    </Select>
                    <HardwareButton
                      label="Import from account"
                      onClick={() => void handleAccountImport()}
                      loading={accountBusy}
                    />
                  </div>
                )}
                {accountBusy && (
                  <p className={styles.hint} role="status">
                    {describeAccountImport(accountProgress)}
                    {accountProgress && `. ${accountImportCount(accountProgress)}`}
                  </p>
                )}
                {accountSummary && !accountProgress && (
                  <p className={styles.hint}>
                    {accountSummary.tones} tone(s): {accountSummary.ok} downloaded,{' '}
                    {accountSummary.skipped} already cached
                    {accountSummary.failed > 0 ? `, ${accountSummary.failed} failed` : ''}.
                  </p>
                )}
                {accountNeedsConnect && (
                  <p className={styles.hint}>Connect TONE3000 above, then press Import again.</p>
                )}
                {accountError && <p className={styles.error}>{accountError}</p>}
                {accountSummary && accountSummary.errors.length > 0 && (
                  <div className={styles.failures}>
                    <ul className={styles.failureList}>
                      {accountSummary.errors.slice(0, 5).map((e, idx) => (
                        <li key={idx}>{e}</li>
                      ))}
                    </ul>
                    {accountSummary.errors.length > 5 && (
                      <p className={styles.hint}>and {accountSummary.errors.length - 5} more</p>
                    )}
                  </div>
                )}
              </div>
            </details>

            {packEmpty && (
              <p className={styles.hint}>
                The starter rig isn&apos;t curated yet — use Start empty or import a backup.
              </p>
            )}
          </>
        ) : (
          <>
            <FactoryPackDisclosure />

            {failuresBlock}

            <div className={styles.actions}>
              {auth.status !== 'connected' ? (
                <HardwareButton
                  label="Connect TONE3000 to download"
                  onClick={() => void auth.connect()}
                  disabled={busy}
                />
              ) : (
                <HardwareButton
                  label={`Download ${FACTORY_PACK.models.length} models`}
                  onClick={() => void handleDownload()}
                  disabled={busy || packEmpty}
                />
              )}
              <HardwareButton
                label="Back"
                onClick={() => {
                  setStep('choose')
                  setError(null)
                  setNeedsConnect(false)
                }}
                disabled={busy}
              />
            </div>
            {stopped && (
              <p className={styles.hint} role="status">
                Download stopped. The files that finished are kept, so the next download skips them.
              </p>
            )}
            {needsConnect && (
              <p className={styles.hint}>Connect TONE3000 above, then press Download again.</p>
            )}
          </>
        )}

        {step === 'choose' && failuresBlock}
        {error && <p className={styles.error}>{error}</p>}
      </div>
    </Dialog>
  )
}
