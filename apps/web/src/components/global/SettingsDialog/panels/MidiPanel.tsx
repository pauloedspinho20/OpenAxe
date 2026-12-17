import { useEffect, useState } from 'react'
import { HardwareButton, Select, Toggle, toast } from '@openaxe/ui'
import { getShellKind } from '../../../../native/openaxe'
import { requestMidiAccess, sendAllNotesOff } from '../../../../midi/midiAccess'
import {
  CAMERA_MIDI_DEVICE_ID,
  type MidiDeviceConfig,
  type MidiDeviceRole,
} from '../../../../midi/types'
import { useCameraModal } from '../../../../state/cameraModalStore'
import { useMidiManager } from '../../../../state/midiManager'
import {
  defaultCameraDeviceConfig,
  getDeviceDisplayName,
  useMidiStore,
} from '../../../../state/midiStore'
import { useSettingsStore } from '../../../../state/settingsStore'
import settingsStyles from '../SettingsDialog.module.css'
import styles from './MidiPanel.module.css'

const ACTIVITY_WINDOW_MS = 350

const TYPE_LABEL = {
  noteon: 'Note',
  cc: 'CC',
  pc: 'PC',
} as const

/**
 * Settings → MIDI panel (PRD §6.2 I1–I7):
 * - Hardware + virtual Camera device list with on/off toggles & activity LEDs
 * - Per-device channel filter, role (Rig / Synth / Both), and custom name
 * - Live MIDI activity monitor (pause / clear)
 * - All Notes Off panic button & link to MIDI Control mappings
 */
export function MidiPanel() {
  const supported = useMidiStore((s) => s.supported)
  const permission = useMidiStore((s) => s.permission)
  const error = useMidiStore((s) => s.error)
  const inputs = useMidiStore((s) => s.inputs)
  const devices = useMidiStore((s) => s.devices)
  const deviceActivity = useMidiStore((s) => s.deviceActivity)
  const monitorEntries = useMidiStore((s) => s.monitorEntries)
  const monitorPaused = useMidiStore((s) => s.monitorPaused)

  const setDeviceEnabled = useMidiStore((s) => s.setDeviceEnabled)
  const setDeviceChannel = useMidiStore((s) => s.setDeviceChannel)
  const setDeviceRole = useMidiStore((s) => s.setDeviceRole)
  const setDeviceCustomName = useMidiStore((s) => s.setDeviceCustomName)
  const removeDisconnectedDevice = useMidiStore((s) => s.removeDisconnectedDevice)
  const ensureCameraDevice = useMidiStore((s) => s.ensureCameraDevice)
  const setMonitorPaused = useMidiStore((s) => s.setMonitorPaused)
  const clearMonitor = useMidiStore((s) => s.clearMonitor)

  const openManager = useMidiManager((s) => s.openManager)
  const closeSettings = useSettingsStore((s) => s.closeSettings)
  const openCameraSetup = useCameraModal((s) => s.openSetup)

  const isPlugin = getShellKind() === 'plugin'

  // Tick briefly after activity arrives so activity LEDs extinguish smoothly.
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    const timestamps = Object.values(deviceActivity)
    if (timestamps.length === 0) return
    const latest = Math.max(...timestamps)
    const remaining = latest + ACTIVITY_WINDOW_MS - Date.now()
    if (remaining <= 0) return
    setNow(Date.now())
    const timer = setTimeout(() => setNow(Date.now()), remaining + 20)
    return () => clearTimeout(timer)
  }, [deviceActivity])

  useEffect(() => {
    if (!isPlugin) ensureCameraDevice()
  }, [isPlugin, ensureCameraDevice])

  const connectedIds = new Set(inputs.map((i) => i.id))

  // Hardware devices: all currently connected + previously seen persisted devices.
  const hardwareList: Array<{ cfg: MidiDeviceConfig; connected: boolean }> = []
  const seen = new Set<string>()
  for (const input of inputs) {
    seen.add(input.id)
    const cfg: MidiDeviceConfig = devices[input.id] ?? {
      id: input.id,
      name: input.name,
      enabled: true,
      channel: null,
      role: 'both',
    }
    hardwareList.push({ cfg, connected: true })
  }
  for (const cfg of Object.values(devices)) {
    if (cfg.virtual || cfg.id === CAMERA_MIDI_DEVICE_ID || seen.has(cfg.id)) continue
    hardwareList.push({ cfg, connected: false })
  }

  const cameraCfg: MidiDeviceConfig = devices[CAMERA_MIDI_DEVICE_ID] ?? defaultCameraDeviceConfig()

  const handleAllNotesOff = () => {
    sendAllNotesOff()
    toast.info('Sent All Notes Off to synth blocks.')
  }

  const handleOpenMappings = () => {
    closeSettings()
    openManager()
  }

  const handleOpenCamera = () => {
    closeSettings()
    openCameraSetup()
  }

  const renderDeviceCard = (cfg: MidiDeviceConfig, connected: boolean, isCamera: boolean) => {
    const lastSeen = deviceActivity[cfg.id] ?? 0
    const active = now - lastSeen < ACTIVITY_WINDOW_MS
    const displayName = getDeviceDisplayName(devices, inputs, cfg.id)

    return (
      <div key={cfg.id} className={styles.deviceCard} data-midi-device={cfg.id}>
        <div className={styles.deviceHeader}>
          <div className={styles.deviceTitleGroup}>
            <span
              className={`${styles.activityLed} ${active ? styles.activityLedActive : ''}`}
              aria-hidden="true"
            />
            <span className={styles.deviceName}>{displayName}</span>
            <span className={`${styles.badge} ${connected ? styles.badgeConnected : ''}`}>
              {isCamera ? 'Virtual' : connected ? 'Connected' : 'Disconnected'}
            </span>
          </div>
          <div className={styles.actionsRow}>
            {isCamera && (
              <HardwareButton size="small" label="Camera setup…" onClick={handleOpenCamera} />
            )}
            {!isCamera && !connected && (
              <HardwareButton
                size="small"
                label="Forget"
                ariaLabel={`Forget ${displayName}`}
                onClick={() => removeDisconnectedDevice(cfg.id)}
              />
            )}
            <Toggle
              label={`Enable ${displayName}`}
              checked={cfg.enabled}
              onChange={(checked) => setDeviceEnabled(cfg.id, checked)}
            />
          </div>
        </div>

        <div className={styles.deviceControls}>
          <label className={styles.fieldLabel}>
            <span>Label</span>
            <input
              type="text"
              className={styles.nameInput}
              value={cfg.customName ?? ''}
              placeholder={cfg.name}
              aria-label={`Custom name for ${cfg.name}`}
              onChange={(e) => setDeviceCustomName(cfg.id, e.target.value)}
            />
          </label>

          <Select
            label="Channel"
            value={cfg.channel === null ? 'all' : String(cfg.channel)}
            aria-label={`Channel filter for ${displayName}`}
            onChange={(e) =>
              setDeviceChannel(cfg.id, e.target.value === 'all' ? null : Number(e.target.value))
            }
          >
            <option value="all">All (1–16)</option>
            {Array.from({ length: 16 }, (_, ch) => (
              <option key={ch} value={String(ch)}>
                Ch {ch + 1}
              </option>
            ))}
          </Select>

          <Select
            label="Routing"
            value={cfg.role}
            aria-label={`Routing role for ${displayName}`}
            onChange={(e) => setDeviceRole(cfg.id, e.target.value as MidiDeviceRole)}
          >
            <option value="both">Rig &amp; Synth</option>
            <option value="rig">Rig only</option>
            {!isCamera && <option value="synth">Synth only</option>}
          </Select>
        </div>
      </div>
    )
  }

  return (
    <>
      <section className={settingsStyles.section} data-tour="settings-midi">
        <span className={`label ${settingsStyles.sectionLabel}`}>Hardware MIDI Access</span>
        {!supported && (
          <p className={settingsStyles.sectionHint}>
            This browser does not support the Web MIDI API (try Chrome, Edge, or the desktop app).
            {!isPlugin && ' The virtual Camera controller below still works without Web MIDI.'}
          </p>
        )}
        {supported && permission !== 'granted' && (
          <div className={styles.actionsRow}>
            <HardwareButton label="Enable MIDI Access" onClick={() => void requestMidiAccess()} />
            {error && <p className={styles.errorText}>{error}</p>}
          </div>
        )}
        {supported && permission === 'granted' && (
          <p className={settingsStyles.sectionHint}>
            MIDI access granted — {connectedIds.size} hardware device
            {connectedIds.size === 1 ? '' : 's'} connected.
          </p>
        )}
        <div className={styles.actionsRow}>
          <HardwareButton label="Open MIDI Mappings…" onClick={handleOpenMappings} />
          <HardwareButton label="All Notes Off" onClick={handleAllNotesOff} />
        </div>
      </section>

      <section className={settingsStyles.section}>
        <span className={`label ${settingsStyles.sectionLabel}`}>MIDI Input Devices</span>
        <div className={styles.deviceList}>
          {!isPlugin && renderDeviceCard(cameraCfg, true, true)}
          {hardwareList.map(({ cfg, connected }) => renderDeviceCard(cfg, connected, false))}
          {hardwareList.length === 0 && (
            <p className={settingsStyles.sectionHint}>
              No hardware MIDI controllers detected yet. Connect a USB MIDI controller or footswitch
              to configure it here.
            </p>
          )}
        </div>
      </section>

      <section className={settingsStyles.section}>
        <div className={styles.deviceHeader}>
          <span className={`label ${settingsStyles.sectionLabel}`}>Activity Monitor</span>
          <div className={styles.actionsRow}>
            <HardwareButton
              size="small"
              label={monitorPaused ? 'Resume' : 'Pause'}
              active={monitorPaused}
              onClick={() => setMonitorPaused(!monitorPaused)}
            />
            <HardwareButton
              size="small"
              label="Clear"
              disabled={monitorEntries.length === 0}
              onClick={clearMonitor}
            />
          </div>
        </div>
        <div className={styles.monitorBox} role="region" aria-label="MIDI activity monitor">
          {monitorEntries.length === 0 ? (
            <div className={styles.monitorEmpty}>No MIDI messages received yet.</div>
          ) : (
            <table className={styles.monitorTable}>
              <thead>
                <tr>
                  <th scope="col">Device</th>
                  <th scope="col">Type</th>
                  <th scope="col">Ch</th>
                  <th scope="col">#</th>
                  <th scope="col">Val</th>
                </tr>
              </thead>
              <tbody>
                {monitorEntries.map((entry) => (
                  <tr key={entry.id}>
                    <td>{entry.deviceName}</td>
                    <td>{TYPE_LABEL[entry.type]}</td>
                    <td>{entry.channel + 1}</td>
                    <td>{entry.number}</td>
                    <td>{entry.value}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      </section>
    </>
  )
}
