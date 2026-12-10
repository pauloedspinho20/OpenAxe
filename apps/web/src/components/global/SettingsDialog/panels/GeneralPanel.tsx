import { useSettingsStore } from '../../../../state/settingsStore'
import { Toggle } from '@openaxe/ui'
import styles from '../SettingsDialog.module.css'

/** App behaviour that is not about audio, sound or storage. */
export function GeneralPanel() {
  const warnUnsavedPreset = useSettingsStore((s) => s.warnUnsavedPreset)
  const setWarnUnsavedPreset = useSettingsStore((s) => s.setWarnUnsavedPreset)

  return (
    <section className={styles.section} data-tour="settings-general">
      <span className={`label ${styles.sectionLabel}`}>Presets</span>
      <div className={styles.row}>
        <Toggle
          label="Warn about unsaved changes"
          checked={warnUnsavedPreset}
          onChange={setWarnUnsavedPreset}
        />
      </div>
      <p className={styles.sectionHint}>
        {warnUnsavedPreset
          ? 'Switching or loading a preset asks first when the current one has changes that have not been saved. On the web, so does closing or reloading the tab.'
          : 'Switching or loading a preset discards unsaved changes without asking. The Save button still lights up while a preset has changes.'}
      </p>
    </section>
  )
}
