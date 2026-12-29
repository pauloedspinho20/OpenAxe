import { useState } from 'react'
import { useTone3000Auth } from '../../../../tone3000/authStore'
import { FACTORY_PACK } from '../../../../factory/factoryPack'
import type { AccountImportScope } from '../../../../tone3000/accountImport'
import { FactoryPackDisclosure } from '../../FactorySetupDialog/FactoryPackDisclosure'
import { HardwareButton, HardwareSwitch, Select } from '@openaxe/ui'
import { useSettingsStore } from '../../../../state/settingsStore'
import { PanelMessages } from './PanelMessages'
import type { Tone3000Jobs } from './useTone3000Jobs'
import styles from '../SettingsDialog.module.css'

/** Tone3000 account connection, the factory pack, and bulk account import. */
export function Tone3000Panel({ jobs }: { jobs: Tone3000Jobs }) {
  const auth = useTone3000Auth()
  const aiToneSearch = useSettingsStore((s) => s.aiToneSearch)
  const setAiToneSearch = useSettingsStore((s) => s.setAiToneSearch)
  const [factoryConfirming, setFactoryConfirming] = useState(false)
  const {
    factoryBusy,
    factoryProgress,
    factorySummary,
    factoryError,
    accountScope,
    accountBusy,
    accountProgress,
    accountSummary,
  } = jobs

  return (
    <>
      <section className={styles.section} data-tour="settings-tone3000">
        <span className={`label ${styles.sectionLabel}`}>Tone3000 Account</span>
        <div className={styles.row}>
          <p className={styles.sectionHint}>
            {auth.status === 'connected'
              ? `Connected${auth.user ? ` as ${auth.user.username}` : ''}.`
              : 'Not connected - browsing works anonymously, but importing/downloading models needs a connection.'}
          </p>
          {auth.status === 'connected' ? (
            <HardwareButton label="Disconnect" onClick={() => auth.disconnect()} />
          ) : (
            <HardwareButton label="Connect Tone3000" onClick={() => void auth.connect()} />
          )}
        </div>
      </section>

      <section className={styles.section}>
        <span className={`label ${styles.sectionLabel}`}>AI Rig Builder</span>
        <div className={styles.row}>
          <HardwareSwitch
            label="Search for captures automatically"
            labelPosition="left"
            checked={aiToneSearch === true}
            onChange={setAiToneSearch}
          />
        </div>
        <p className={styles.sectionHint}>
          {aiToneSearch
            ? 'When a rig needs captures, the builder searches TONE3000 for them by itself. Only the names of the gear are sent.'
            : 'The builder searches TONE3000 only when you click Search on a block.'}
        </p>
      </section>

      {/* Factory pack — the curated starter rig, downloadable after first run.
          It is offered in the first-run dialog, but that dialog is shown once
          and never again, so skipping it (or clearing data later) used to
          leave no way back to the pack. */}
      <section className={styles.section}>
        <span className={`label ${styles.sectionLabel}`}>Factory Pack</span>
        <p className={styles.sectionHint}>
          Downloads the {FACTORY_PACK.models.length} curated captures (amps, pedals and cab IRs)
          from Tone3000 and builds the starter presets from them. Models already in your library are
          skipped, so re-running this only fetches what is missing.
        </p>
        <div className={styles.actions}>
          <HardwareButton
            label={
              factoryProgress
                ? `Downloading ${factoryProgress.done}/${factoryProgress.total}`
                : 'Download Factory Pack'
            }
            disabled={
              factoryBusy || auth.status !== 'connected' || FACTORY_PACK.models.length === 0
            }
            onClick={() => setFactoryConfirming(true)}
          />
        </div>
        {auth.status !== 'connected' && (
          <p className={styles.sectionHint}>
            Connect your Tone3000 account above to download the pack.
          </p>
        )}
        {factoryConfirming && (
          <div className={styles.confirmBox}>
            <FactoryPackDisclosure />
            <p className={styles.confirmText}>
              This puts the pack&rsquo;s presets in the first empty places of your preset list. Your
              own presets are left alone, and nothing already downloaded is fetched again.
            </p>
            <div className={styles.actions}>
              <HardwareButton
                label="Download Factory Pack"
                disabled={factoryBusy}
                onClick={() => {
                  setFactoryConfirming(false)
                  void jobs.downloadFactory()
                }}
              />
              <HardwareButton label="Cancel" onClick={() => setFactoryConfirming(false)} />
            </div>
          </div>
        )}
        {factorySummary && !factoryProgress && (
          <p className={styles.sectionHint}>
            {factorySummary.downloaded} downloaded, {factorySummary.skipped} already cached,{' '}
            {factorySummary.placedPresets} preset(s) placed
            {factorySummary.failed.length > 0 ? `, ${factorySummary.failed.length} failed` : ''}.
          </p>
        )}
        {factorySummary && factorySummary.failed.length > 0 && (
          <p className={styles.errorText}>
            {factorySummary.failed
              .slice(0, 3)
              .map((f) => `${f.name}: ${f.error}`)
              .join('; ')}
            {factorySummary.failed.length > 3 ? '' : ''}
          </p>
        )}
        {factoryError && <p className={styles.errorText}>{factoryError}</p>}
      </section>

      {/* Tone3000 Library — bulk import from account history */}
      <section className={styles.section}>
        <span className={`label ${styles.sectionLabel}`}>
          Tone3000 Library — Import Account Tones
        </span>
        <p className={styles.sectionHint}>
          Bulk-download every model file from your Tone3000 account into the local library. Choose
          the scope, then import — skips anything already cached, throttled to Tone3000’s 100
          req/min.
        </p>
        <div className={styles.row}>
          <Select
            label="Scope"
            value={accountScope}
            onChange={(e) => jobs.setAccountScope(e.target.value as AccountImportScope)}
            aria-label="Account tones scope"
            className={styles.field}
            disabled={accountBusy}
          >
            <option value="all">All</option>
            <option value="downloaded">Downloaded</option>
            <option value="favorited">Favorited</option>
            <option value="created">My models</option>
          </Select>
          <HardwareButton
            label={
              accountProgress
                ? `IMPORTING ${accountProgress.currentTone}/${accountProgress.totalTones}`
                : 'IMPORT FROM TONE3000'
            }
            disabled={accountBusy || auth.status !== 'connected'}
            onClick={() => void jobs.importAccount()}
          />
        </div>
        {auth.status !== 'connected' && (
          <p className={styles.sectionHint}>Connect your Tone3000 account above to import.</p>
        )}
        {accountProgress && (
          <p className={styles.sectionHint}>
            {accountProgress.status === 'fetching_models'
              ? `Fetching models for ${accountProgress.toneTitle}`
              : accountProgress.status === 'downloading'
                ? `Downloading ${accountProgress.toneTitle}`
                : `${accountProgress.toneTitle} — ${accountProgress.status}`}{' '}
            {accountProgress.currentTone}/{accountProgress.totalTones} tones
          </p>
        )}
        {accountSummary && !accountProgress && (
          <p className={styles.sectionHint}>
            {accountSummary.tones} tone(s): {accountSummary.ok} downloaded, {accountSummary.skipped}{' '}
            already cached
            {accountSummary.failed > 0 ? `, ${accountSummary.failed} failed` : ''}.
          </p>
        )}
        {accountSummary && accountSummary.errors.length > 0 && (
          <p className={styles.errorText}>
            {accountSummary.errors.slice(0, 3).join('; ')}
            {accountSummary.errors.length > 3 ? '' : ''}
          </p>
        )}
        <PanelMessages status={jobs.accountStatus} error={jobs.accountError} />
      </section>
    </>
  )
}
