import {
  BottomSheet,
  HardwareButton,
  HardwareSwitch,
  HelpIcon,
  MidiIcon,
  MixerIcon,
  SettingsIcon,
} from '@openaxe/ui'
import type { Theme } from '../../../hooks/useTheme'
import { HeaderPerfWidget } from '../HeaderPerfWidget/HeaderPerfWidget'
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
  onOpenMixer?: (() => void) | undefined
  mixerAlert?: boolean
  onOpenHelp: () => void
  onOpenAbout: () => void
}

/**
 * Bottom sheet holding secondary global utilities (Theme, Settings, MIDI, Help,
 * About, and Performance readout) so the mobile top bar stays a slim single row.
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
  onOpenMixer,
  mixerAlert = false,
  onOpenHelp,
  onOpenAbout,
}: MobileToolsSheetProps) {
  return (
    <BottomSheet open={open} onClose={onClose} title="TOOLS" ariaLabel="Tools & settings">
      <section className={styles.section}>
        <span className={`label ${styles.sectionLabel}`}>Appearance</span>
        <div className={styles.row}>
          <span className={styles.rowLabel}>Chassis finish</span>
          <HardwareSwitch
            label="Theme"
            checked={theme === 'light'}
            onChange={(checked) => onThemeChange(checked ? 'light' : 'dark')}
          />
        </div>
      </section>

      <section className={styles.section}>
        <span className={`label ${styles.sectionLabel}`}>Quick Actions</span>
        <div className={styles.actionGrid}>
          {onOpenMixer && (
            <HardwareButton
              label="Global Mixer"
              icon={<MixerIcon size={16} />}
              active={mixerAlert}
              tone="on"
              fullWidth
              onClick={() => {
                onClose()
                onOpenMixer()
              }}
              title="Open Global Mixer (M)"
            />
          )}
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
            tone="on"
            fullWidth
            onClick={() => {
              onClose()
              onOpenMidi()
            }}
            title={midiStatusTitle}
          />
          <HardwareButton
            label="Help & Tours"
            icon={<HelpIcon size={16} />}
            fullWidth
            onClick={() => {
              onClose()
              onOpenHelp()
            }}
            title="Interactive tours & keyboard shortcuts"
          />
          <HardwareButton
            label="About OpenAxe"
            fullWidth
            onClick={() => {
              onClose()
              onOpenAbout()
            }}
          />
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
