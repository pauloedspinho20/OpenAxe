import { BottomSheet, HardwareButton, MidiIcon, SettingsIcon, Toggle } from '@openaxe/ui'
import type { Theme } from '../../../hooks/useTheme'
import { HeaderPerfWidget } from '../HeaderPerfWidget/HeaderPerfWidget'
import { TempoControl } from '../TempoControl/TempoControl'
import styles from './MobileToolsSheet.module.css'

export interface MobileToolsSheetProps {
  open: boolean
  onClose: () => void
  theme: Theme
  onThemeChange: (theme: Theme) => void
  context: AudioContext | null
  midiConnected: boolean
  midiStatusTitle: string
  onOpenSettings: () => void
  onOpenMidi: () => void
  onOpenAbout: () => void
}

/**
 * Bottom sheet holding secondary global utilities (Tempo/Metronome, Theme,
 * Settings, MIDI, About, and Performance readout) so the mobile top bar stays
 * a slim single row.
 */
export function MobileToolsSheet({
  open,
  onClose,
  theme,
  onThemeChange,
  context,
  midiConnected,
  midiStatusTitle,
  onOpenSettings,
  onOpenMidi,
  onOpenAbout,
}: MobileToolsSheetProps) {
  return (
    <BottomSheet open={open} onClose={onClose} title="TOOLS" ariaLabel="Tools & settings">
      <section className={styles.section}>
        <span className={`label ${styles.sectionLabel}`}>Tempo &amp; Metronome</span>
        <div className={styles.tempoBox}>
          <TempoControl />
        </div>
      </section>

      <section className={styles.section}>
        <span className={`label ${styles.sectionLabel}`}>Appearance</span>
        <div className={styles.row}>
          <span className={styles.rowLabel}>Chassis finish</span>
          <Toggle
            label="Theme"
            checked={theme === 'light'}
            onChange={(checked) => onThemeChange(checked ? 'light' : 'dark')}
          />
        </div>
      </section>

      <section className={styles.section}>
        <span className={`label ${styles.sectionLabel}`}>Quick Actions</span>
        <div className={styles.actionGrid}>
          <HardwareButton
            label="Settings"
            icon={<SettingsIcon size={16} />}
            fullWidth
            onClick={() => {
              onClose()
              onOpenSettings()
            }}
            title="Open app settings"
          />
          <HardwareButton
            label="MIDI"
            icon={<MidiIcon size={16} />}
            active={midiConnected}
            fullWidth
            onClick={() => {
              onClose()
              onOpenMidi()
            }}
            title={midiStatusTitle}
          />
          <div className={styles.actionFull}>
            <HardwareButton
              label="About OpenAxe"
              fullWidth
              onClick={() => {
                onClose()
                onOpenAbout()
              }}
            />
          </div>
        </div>
      </section>

      <section className={styles.section}>
        <span className={`label ${styles.sectionLabel}`}>Performance</span>
        <div className={styles.perfCard}>
          <HeaderPerfWidget context={context} />
        </div>
      </section>
    </BottomSheet>
  )
}
