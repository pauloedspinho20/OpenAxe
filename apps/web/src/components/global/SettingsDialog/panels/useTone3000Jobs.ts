import { useCallback, useState } from 'react'
import {
  downloadFactoryPack,
  type FactoryDownloadSummary,
} from '../../../../factory/factoryDownload'
import { refreshBanks, setFactorySetupDone } from '../../../../factory/factorySetup'
import {
  importAccountTones,
  type AccountImportProgress,
  type AccountImportResult,
  type AccountImportScope,
} from '../../../../tone3000/accountImport'
import { Tone3000Library } from '../../../../tone3000/library'

export interface Tone3000Jobs {
  factoryBusy: boolean
  factoryProgress: { done: number; total: number } | null
  factorySummary: FactoryDownloadSummary | null
  factoryError: string | null
  downloadFactory: () => Promise<void>
  accountScope: AccountImportScope
  setAccountScope: (scope: AccountImportScope) => void
  accountBusy: boolean
  accountProgress: AccountImportProgress | null
  accountSummary: AccountImportResult | null
  accountStatus: string | null
  accountError: string | null
  importAccount: () => Promise<void>
  /** Clears the account-import result line (called when the dialog reopens). */
  clearMessages: () => void
}

/**
 * The two Tone3000 downloads Settings can start. Both run for minutes and keep
 * going if the dialog is closed, so their state is held by the dialog shell
 * (which stays mounted while closed) rather than by the panel (which does not):
 * reopening mid-download shows the progress and keeps the button disabled
 * instead of offering a second, concurrent download.
 *
 * `onCacheChanged` lets the storage panel recount cached files after either
 * download adds some.
 */
export function useTone3000Jobs(onCacheChanged: () => void): Tone3000Jobs {
  const [factoryBusy, setFactoryBusy] = useState(false)
  const [factoryProgress, setFactoryProgress] = useState<{ done: number; total: number } | null>(
    null,
  )
  const [factorySummary, setFactorySummary] = useState<FactoryDownloadSummary | null>(null)
  const [factoryError, setFactoryError] = useState<string | null>(null)
  const [accountScope, setAccountScope] = useState<AccountImportScope>('all')
  const [accountBusy, setAccountBusy] = useState(false)
  const [accountProgress, setAccountProgress] = useState<AccountImportProgress | null>(null)
  const [accountSummary, setAccountSummary] = useState<AccountImportResult | null>(null)
  const [accountStatus, setAccountStatus] = useState<string | null>(null)
  const [accountError, setAccountError] = useState<string | null>(null)

  const downloadFactory = async () => {
    setFactoryBusy(true)
    setFactoryError(null)
    setFactorySummary(null)
    try {
      const result = await downloadFactoryPack((p) =>
        setFactoryProgress({ done: p.done, total: p.total }),
      )
      setFactorySummary(result)
      // Mark first-run setup handled and re-read both banks in place, so the
      // newly placed presets and scene appear without a reload — the same
      // thing the first-run dialog does, and the reason the engine can stay
      // powered on through it.
      setFactorySetupDone()
      await refreshBanks()
      onCacheChanged()
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err)
      setFactoryError(
        message === 'Not authenticated'
          ? 'Downloading the factory pack needs a Tone3000 account connection.'
          : message,
      )
    } finally {
      setFactoryProgress(null)
      setFactoryBusy(false)
    }
  }

  const importAccount = async () => {
    setAccountBusy(true)
    setAccountStatus(null)
    setAccountError(null)
    setAccountSummary(null)
    try {
      const result = await importAccountTones({
        scope: accountScope,
        onProgress: (p) => setAccountProgress(p),
      })
      setAccountProgress(null)
      setAccountSummary(result)
      await Tone3000Library.refresh()
      onCacheChanged()
      if (result.tones === 0) {
        setAccountStatus('No tones found for that scope in your Tone3000 account.')
      } else if (result.failed > 0) {
        setAccountError(
          `Import: ${result.ok} downloaded, ${result.skipped} already cached, ${result.failed} failed. ${result.errors.slice(0, 3).join('; ')}${result.errors.length > 3 ? '…' : ''}`,
        )
      } else {
        setAccountStatus(
          `Imported ${result.tones} tone(s): ${result.ok} downloaded, ${result.skipped} already cached.`,
        )
      }
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err)
      if (message === 'Not authenticated') {
        setAccountError(
          'Importing your account tones needs a Tone3000 account connection — connect above, then retry.',
        )
      } else {
        setAccountError(`Account import failed: ${message}`)
      }
      setAccountProgress(null)
    } finally {
      setAccountBusy(false)
    }
  }

  const clearMessages = useCallback(() => {
    setAccountStatus(null)
    setAccountError(null)
  }, [])

  return {
    factoryBusy,
    factoryProgress,
    factorySummary,
    factoryError,
    downloadFactory,
    accountScope,
    setAccountScope,
    accountBusy,
    accountProgress,
    accountSummary,
    accountStatus,
    accountError,
    importAccount,
    clearMessages,
  }
}
