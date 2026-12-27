import { useState } from 'react'
import { HardwareButton, HardwareSwitch, Select } from '@openaxe/ui'
import pkg from '../../../../../package.json'
import { useSettingsStore } from '../../../../state/settingsStore'
import { THEME_LABELS, useTheme, type Theme } from '../../../../hooks/useTheme'
import { checkForUpdatesNow } from '../../../../hooks/useUpdateCheck'
import { useTourStore } from '../../../../onboarding/tourStore'
import { getShellKind } from '../../../../native/openaxe'
import { LANDING_DOWNLOAD_URL } from '../../../../config/landing'
import { PanelMessages } from './PanelMessages'
import styles from '../SettingsDialog.module.css'

const THEMES: Theme[] = ['dark', 'light']

/** App behaviour that is not about audio, sound or storage. */
export function GeneralPanel() {
  const warnUnsavedPreset = useSettingsStore((s) => s.warnUnsavedPreset)
  const setWarnUnsavedPreset = useSettingsStore((s) => s.setWarnUnsavedPreset)
  const powerOnMuted = useSettingsStore((s) => s.powerOnMuted)
  const setPowerOnMuted = useSettingsStore((s) => s.setPowerOnMuted)
  const checkForUpdates = useSettingsStore((s) => s.checkForUpdates)
  const setCheckForUpdates = useSettingsStore((s) => s.setCheckForUpdates)
  const { theme, setTheme } = useTheme()
  // The DAW decides when a plugin processes audio; there is no power-on.
  const isPlugin = getShellKind() === 'plugin'

  const [checking, setChecking] = useState(false)
  const [updateStatus, setUpdateStatus] = useState<string | null>(null)
  const [updateError, setUpdateError] = useState<string | null>(null)
  const [newerTag, setNewerTag] = useState<string | null>(null)
  const [tourStatus, setTourStatus] = useState<string | null>(null)

  const handleCheckNow = async () => {
    setChecking(true)
    setUpdateStatus(null)
    setUpdateError(null)
    setNewerTag(null)
    const outcome = await checkForUpdatesNow()
    setChecking(false)
    if (outcome.status === 'available') {
      setNewerTag(outcome.release.tag)
    } else if (outcome.status === 'current') {
      setUpdateStatus(`You have the latest version (${pkg.version}).`)
    } else {
      setUpdateError('Could not reach the update server. Check your connection and try again.')
    }
  }

  const handleResetTours = () => {
    useTourStore.getState().resetProgress()
    // Same as Help → Reset tour progress: the welcome walkthrough comes back
    // (at once if it has not already run this session, else on next start).
    setTourStatus('Guided tours reset. The welcome walkthrough will run again.')
  }

  return (
    <>
      <section className={styles.section} data-tour="settings-general">
        <span className={`label ${styles.sectionLabel}`}>Presets</span>
        <div className={styles.row}>
          <HardwareSwitch
            label="Warn about unsaved changes"
            labelPosition="left"
            checked={warnUnsavedPreset}
            onChange={setWarnUnsavedPreset}
          />
        </div>
        <p className={styles.sectionHint}>
          {warnUnsavedPreset
            ? 'Switching or loading a preset asks first when the current one has changes that have not been saved.'
            : 'Switching or loading a preset discards unsaved changes without asking. The Save button still lights up while a preset has changes.'}
        </p>
      </section>

      <section className={styles.section}>
        <span className={`label ${styles.sectionLabel}`}>Appearance</span>
        <div className={styles.row}>
          <Select
            label="Finish"
            value={theme}
            onChange={(e) => setTheme(e.target.value as Theme)}
            aria-label="Finish"
            className={styles.field}
          >
            {THEMES.map((t) => (
              <option key={t} value={t}>
                {THEME_LABELS[t]}
              </option>
            ))}
          </Select>
        </div>
        <p className={styles.sectionHint}>The same switch as Theme in the header.</p>
      </section>

      {!isPlugin && (
        <section className={styles.section}>
          <span className={`label ${styles.sectionLabel}`}>Startup</span>
          <div className={styles.row}>
            <HardwareSwitch
              labelPosition="left"
              label="Power on muted"
              checked={powerOnMuted}
              onChange={setPowerOnMuted}
            />
          </div>
          <p className={styles.sectionHint}>
            {powerOnMuted
              ? 'POWER ON starts with the output muted; press MUTE on the output rail to hear the rig. Start live powers on unmuted.'
              : 'POWER ON starts with the output live. Start muted powers on muted for that one time.'}
          </p>
        </section>
      )}

      <section className={styles.section}>
        <span className={`label ${styles.sectionLabel}`}>Updates</span>
        <div className={styles.row}>
          <HardwareSwitch
            label="Check for updates"
            labelPosition="left"
            checked={checkForUpdates}
            onChange={setCheckForUpdates}
          />
          <HardwareButton
            label={checking ? 'Checking' : 'Check now'}
            disabled={checking}
            onClick={() => void handleCheckNow()}
          />
        </div>
        <p className={styles.sectionHint}>
          {checkForUpdates
            ? 'On start and once a day, OpenAxe asks its download site for the latest version number. Nothing about you or your rig is sent.'
            : 'OpenAxe never asks for updates on its own. Check now asks once.'}{' '}
          This is version {pkg.version}.
        </p>
        {newerTag && (
          <p className={styles.statusText} role="status">
            Version {newerTag} is available.{' '}
            <a href={LANDING_DOWNLOAD_URL} target="_blank" rel="noopener">
              Download
            </a>
          </p>
        )}
        <PanelMessages status={updateStatus} error={updateError} />
      </section>

      <section className={styles.section}>
        <span className={`label ${styles.sectionLabel}`}>Help</span>
        <div className={styles.row}>
          <HardwareButton label="Reset guided tours" onClick={handleResetTours} />
        </div>
        <p className={styles.sectionHint}>
          Marks every guided tour as not seen, the same as Help → Reset tour progress. Any tour can
          also be started from the Help menu at any time.
        </p>
        <PanelMessages status={tourStatus} />
      </section>
    </>
  )
}
