import { useEffect, useRef, useState } from 'react'
import type { GraphRig } from '../../../engine/GraphRig'
import type { EngineStatus } from '../../../hooks/useAudioEngine'
import { ButtonGroup, Dialog, HardwareButton, HardwareSwitch, HelpIcon } from '@openaxe/ui'
import { useTheme } from '../../../hooks/useTheme'
import { getShellKind } from '../../../native/openaxe'
import { startTour } from '../../../onboarding/tourRunner'
import { SETTINGS_TABS, useSettingsStore, type SettingsTab } from '../../../state/settingsStore'
import { HeaderPerfWidget } from '../HeaderPerfWidget/HeaderPerfWidget'
import styles from './SettingsDialog.module.css'
import { AudioPanel } from './panels/AudioPanel'
import { SoundPanel } from './panels/SoundPanel'
import { MidiPanel } from './panels/MidiPanel'
import { CameraPanel } from './panels/CameraPanel'
import { GeneralPanel } from './panels/GeneralPanel'
import { Tone3000Panel } from './panels/Tone3000Panel'
import { StoragePanel } from './panels/StoragePanel'
import { useTone3000Browser } from '../../../tone3000/browserStore'
import { useTone3000Jobs } from './panels/useTone3000Jobs'

export interface SettingsDialogProps {
  open: boolean
  onClose: () => void
  rig: GraphRig | null
  context: AudioContext | null
  status: EngineStatus
  outputSelectionSupported: boolean
  onPowerOff: () => Promise<void>
  onPowerOn: () => Promise<void>
}

const TAB_LABELS: Record<SettingsTab, string> = {
  audio: 'Audio',
  sound: 'Sound',
  midi: 'MIDI',
  camera: 'Camera',
  general: 'General',
  tone3000: 'Tone3000',
  storage: 'Storage',
}

/**
 * The app's central control panel: audio I/O, buffer/latency, NAM model
 * quality, diagnostics, Tone3000 account, cache, and whole-app backup. Opened
 * from the header's SETTINGS button - see App.tsx.
 *
 * Each tab is its own panel under `panels/`, holding its own state and result
 * messages. The open tab lives in settingsStore, so the dialog reopens on it
 * and the Settings tour can switch to the tab a step points at. Panels unmount when the dialog closes, so their
 * confirmations and messages start fresh on reopen. The one exception is the
 * Tone3000 downloads, which keep running after close: their state is held
 * here, by `useTone3000Jobs`, because this component stays mounted.
 */
export function SettingsDialog({
  open,
  onClose,
  rig,
  context,
  status,
  outputSelectionSupported,
  onPowerOff,
  onPowerOn,
}: SettingsDialogProps) {
  // Bumped when a Tone3000 download adds cached files, so the storage panel recounts.
  const [cacheVersion, setCacheVersion] = useState(0)
  const tone3000Jobs = useTone3000Jobs(() => setCacheVersion((v) => v + 1))
  const { clearMessages: clearTone3000Messages } = tone3000Jobs
  const storedTab = useSettingsStore((s) => s.settingsTab)
  // A plugin has no camera control (issue #663).
  const tabs = SETTINGS_TABS.filter((id) => id !== 'camera' || getShellKind() !== 'plugin')
  const tab = tabs.includes(storedTab) ? storedTab : 'audio'
  const setTab = useSettingsStore((s) => s.setSettingsTab)
  // The catalog opens above this dialog and closes on its own.
  const browsing = useTone3000Browser((s) => s.open)
  const { theme, setTheme } = useTheme()

  useEffect(() => {
    if (open) clearTone3000Messages()
  }, [open, clearTone3000Messages])

  useEffect(() => {
    if (!open || browsing) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [open, browsing, onClose])

  // On a phone the tabs scroll: bring the open one into view.
  const tabsRef = useRef<HTMLDivElement | null>(null)
  useEffect(() => {
    if (!open) return
    tabsRef.current
      ?.querySelector('[aria-selected="true"]')
      ?.scrollIntoView?.({ block: 'nearest', inline: 'center' })
  }, [open, tab])

  if (!open) return null

  return (
    <Dialog
      open={open}
      onClose={onClose}
      closeDisabled={browsing}
      title="Settings"
      className={styles.dialog}
      mobilePresentation="fullscreen"
      headerActions={
        <>
          <HardwareSwitch
            label="Theme"
            labelPosition="left"
            led={false}
            checked={theme === 'light'}
            onChange={(checked) => setTheme(checked ? 'light' : 'dark')}
          />
          <span className={styles.headerDivider} aria-hidden="true" />
          <HeaderPerfWidget context={context} />
          <span className={styles.headerDivider} aria-hidden="true" />
          <HardwareButton
            size="small"
            icon={<HelpIcon size={14} />}
            iconOnly
            label="Tour this dialog"
            title="Tour Settings & Audio I/O"
            onClick={() => void startTour('settings')}
          />
        </>
      }
    >
      <div ref={tabsRef} className={styles.tabs} data-tour="settings-tabs">
        <ButtonGroup
          mode="tablist"
          label="Settings sections"
          stretch
          value={tab}
          onChange={setTab}
          items={tabs.map((id) => ({ value: id, label: TAB_LABELS[id] }))}
          size="medium"
          uppercase
        />
      </div>
      {/* Every panel stays mounted and the inactive ones are hidden, so a
          half-finished confirmation or an import preview survives a look at
          another tab. */}
      <div className={styles.tabPanels}>
        {tabs.map((id) => (
          <div
            key={id}
            role="tabpanel"
            aria-label={TAB_LABELS[id]}
            hidden={tab !== id}
            className={styles.tabPanel}
            data-settings-tab={id}
          >
            {id === 'audio' && (
              <AudioPanel
                rig={rig}
                context={context}
                status={status}
                outputSelectionSupported={outputSelectionSupported}
                onPowerOff={onPowerOff}
                onPowerOn={onPowerOn}
              />
            )}
            {id === 'sound' && <SoundPanel rig={rig} />}
            {id === 'midi' && <MidiPanel />}
            {/* Only while shown: its preview keeps every vision model running. */}
            {id === 'camera' && tab === 'camera' && <CameraPanel />}
            {id === 'general' && <GeneralPanel />}
            {id === 'tone3000' && <Tone3000Panel jobs={tone3000Jobs} />}
            {id === 'storage' && <StoragePanel cacheVersion={cacheVersion} />}
          </div>
        ))}
      </div>
    </Dialog>
  )
}
