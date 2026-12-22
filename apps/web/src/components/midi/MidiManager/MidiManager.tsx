import { useEffect, useState } from 'react'
import { useMidiManager } from '../../../state/midiManager'
import { getDeviceDisplayName, useMidiStore } from '../../../state/midiStore'
import { useSettingsStore } from '../../../state/settingsStore'
import { armLearn, requestMidiAccess } from '../../../midi/midiAccess'
import { actionKey, actionLabel, type MidiAction } from '../../../midi/actions'
import { formatMidiMatch, messageMatches } from '../../../midi/message'
import { CAMERA_MIDI_DEVICE_ID } from '../../../midi/types'
import { getShellKind } from '../../../native/openaxe'
import { PRESET_SLOT_COUNT } from '../../../presets/presetBank'
import { PRESET_SCENE_COUNT } from '../../../presets/scenes'
import { getParamSchema } from '../../../effects/paramSchema'
import { useGraphStore, type BlockInstance } from '../../../state/graphStore'
import { LOOPER_ACTIONS } from '../../../engine/looper'
import { BLOCK_OPTIONS, blockInstanceLabel } from '../../grid/blockOptions'
import { Dialog, HardwareButton, HelpIcon, Select } from '@openaxe/ui'
import { startTour } from '../../../onboarding/tourRunner'
import styles from './MidiManager.module.css'

export function MidiManager() {
  const open = useMidiManager((s) => s.open)
  if (!open) return null
  return <MidiManagerBody />
}

/**
 * Display label for a knob mapping: "Delay · Feedback". Falls back to the
 * raw param key when the schema has no label for it, and names the orphan
 * when the block is gone (the row's Clear button still removes it).
 */
function paramRowLabel(
  action: Extract<MidiAction, { kind: 'param' }>,
  blocks: BlockInstance[],
): string {
  const block = blocks.find((b) => b.id === action.blockId)
  if (!block) return `Removed block · ${action.paramKey}`
  const blockLabel = blockInstanceLabel(block, blocks)
  let fieldLabel: string | undefined
  try {
    fieldLabel = getParamSchema(block.kind).find((f) => f.key === action.paramKey)?.label
  } catch {
    fieldLabel = undefined
  }
  return `${blockLabel} · ${fieldLabel ?? action.paramKey}`
}

/** Whether the switch learned for Cycle can be held to clear, which takes a release message. */
function HoldNote() {
  const cycle = useMidiStore((s) =>
    s.mappings.find((m) => m.action.kind === 'looper' && m.action.command === 'cycle'),
  )
  return (
    <p className={styles.hint} role="status">
      Cycle is one switch for everything: press to record, play and overdub, press twice to stop,
      hold for a second to clear.{' '}
      {cycle?.match.type === 'pc'
        ? 'Hold is not available with this switch: a Program Change has no release message. Use a Note or CC switch for it, or learn Clear on another one.'
        : cycle && !cycle.hasRelease
          ? 'Hold is not available yet: this switch has not sent a release message. Set it to momentary on your controller, then press and let go once.'
          : ''}
    </p>
  )
}

function MappingRow({ action, label }: { action: MidiAction; label?: string }) {
  const key = actionKey(action)
  const mapping = useMidiStore((s) => s.mappings.find((m) => actionKey(m.action) === key))
  const devices = useMidiStore((s) => s.devices)
  const inputs = useMidiStore((s) => s.inputs)
  const setMappingDevice = useMidiStore((s) => s.setMappingDevice)
  const learningKey = useMidiStore((s) => s.learning?.actionKey)
  const lastMessage = useMidiStore((s) => s.lastMessage)
  const isLearning = learningKey === key
  const [flash, setFlash] = useState(false)

  useEffect(() => {
    if (!mapping || !lastMessage || !messageMatches(lastMessage, mapping.match)) return
    setFlash(true)
    const timeout = setTimeout(() => setFlash(false), 300)
    return () => clearTimeout(timeout)
  }, [lastMessage, mapping])

  const deviceOptions = Object.values(devices)
  const matchDeviceLabel = mapping?.match.deviceId
    ? getDeviceDisplayName(devices, inputs, mapping.match.deviceId)
    : undefined

  return (
    <div className={`${styles.row} ${flash ? styles.rowFlash : ''}`}>
      <span className={styles.rowLabel}>{label ?? actionLabel(action)}</span>
      <span className={mapping ? styles.binding : styles.bindingUnbound}>
        {mapping ? formatMidiMatch(mapping.match, matchDeviceLabel) : 'Unbound'}
      </span>
      {mapping && deviceOptions.length > 0 && (
        <Select
          value={mapping.match.deviceId ?? ''}
          aria-label={`Device filter for ${label ?? actionLabel(action)}`}
          onChange={(e) => setMappingDevice(mapping.id, e.target.value || null)}
        >
          <option value="">Any hardware</option>
          {deviceOptions.map((d) => (
            <option key={d.id} value={d.id}>
              {getDeviceDisplayName(devices, inputs, d.id)}
            </option>
          ))}
        </Select>
      )}
      <HardwareButton
        label={isLearning ? 'Listening' : 'Learn'}
        active={isLearning}
        tone="on"
        onClick={() => (isLearning ? useMidiStore.getState().cancelLearn(key) : armLearn(action))}
      />
      <HardwareButton
        size="small"
        label="Clear"
        ariaLabel={`Clear ${label ?? actionLabel(action)}`}
        disabled={!mapping}
        onClick={() => useMidiStore.getState().clearMappingForAction(key)}
      />
    </div>
  )
}

function MidiManagerBody() {
  const closeManager = useMidiManager((s) => s.closeManager)
  const openSettings = useSettingsStore((s) => s.openSettings)
  const supported = useMidiStore((s) => s.supported)
  const permission = useMidiStore((s) => s.permission)
  const error = useMidiStore((s) => s.error)
  const inputs = useMidiStore((s) => s.inputs)
  const devices = useMidiStore((s) => s.devices)
  const lastMessage = useMidiStore((s) => s.lastMessage)
  const mappings = useMidiStore((s) => s.mappings)
  const blocks = useGraphStore((s) => s.blocks)
  const [jumpInput, setJumpInput] = useState('1')

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') closeManager()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [closeManager])

  // Issue #396: cancel any active learn when MIDI Control closes/unmounts.
  useEffect(() => {
    return () => {
      if (useMidiStore.getState().learning) {
        useMidiStore.getState().cancelLearn()
      }
    }
  }, [])

  const isPlugin = getShellKind() === 'plugin'
  const connected = supported && permission === 'granted'
  const cameraEnabled = !isPlugin && (devices[CAMERA_MIDI_DEVICE_ID]?.enabled ?? true)
  const canMap = connected || cameraEnabled

  const enabledHardwareCount = inputs.filter((i) => devices[i.id]?.enabled ?? true).length
  const presetMappings = mappings
    .flatMap((m) => (m.action.kind === 'scene' ? [{ ...m, scene: m.action.scene }] : []))
    .sort((a, b) => a.scene - b.scene)
  const paramMappings = mappings.filter((m) => m.action.kind === 'param')
  // Until the Looper is in the palette (issue #719), only for a rig that has one.
  const showLooper =
    BLOCK_OPTIONS.some((o) => o.kind === 'looper') ||
    blocks.some((b) => b.kind === 'looper') ||
    mappings.some((m) => m.action.kind === 'looper')

  const handleOpenDeviceSettings = () => {
    closeManager()
    openSettings('midi')
  }

  return (
    <Dialog
      open={true}
      onClose={closeManager}
      title="MIDI CONTROL"
      width="min(620px, 92vw)"
      zIndex={300}
      mobilePresentation="fullscreen"
      headerActions={
        <HardwareButton
          size="small"
          icon={<HelpIcon size={14} />}
          iconOnly
          label="Tour this dialog"
          title="Tour MIDI Control"
          onClick={() => void startTour('midi')}
        />
      }
    >
      <div className={styles.section} data-tour="midi-status">
        {!supported && (
          <p className={styles.hint}>
            This browser doesn't support the Web MIDI API. Try Chrome or Edge for hardware MIDI.
          </p>
        )}
        {supported && permission !== 'granted' && (
          <>
            <p className={styles.hint}>Enable MIDI to learn footswitch/controller mappings.</p>
            {error && <p className={styles.error}>{error}</p>}
            <HardwareButton label="Enable MIDI" onClick={() => void requestMidiAccess()} />
          </>
        )}
        {connected && (
          <p className={styles.hint}>
            {enabledHardwareCount} of {inputs.length} hardware device
            {inputs.length === 1 ? '' : 's'} enabled
          </p>
        )}
        <div className={styles.addRow}>
          <HardwareButton
            size="small"
            label="MIDI Device Settings"
            onClick={handleOpenDeviceSettings}
          />
          <p className={styles.hint}>
            Last received:{' '}
            {lastMessage ? formatMidiMatch(lastMessage, lastMessage.deviceName) : '—'}
          </p>
        </div>
      </div>

      {canMap && (
        <>
          <div className={styles.section} data-tour="midi-mappings">
            <span className={styles.sectionTitle}>Scene Triggers</span>
            {Array.from({ length: PRESET_SCENE_COUNT }, (_, i) => (
              <MappingRow key={i} action={{ kind: 'slot', slot: i }} />
            ))}
          </div>

          <div className={styles.section}>
            <span className={styles.sectionTitle}>Navigation</span>
            <MappingRow action={{ kind: 'nextScene' }} />
            <MappingRow action={{ kind: 'prevScene' }} />
            <MappingRow action={{ kind: 'nextSlot' }} />
            <MappingRow action={{ kind: 'prevSlot' }} />
          </div>

          {showLooper && (
            <div className={styles.section}>
              <span className={styles.sectionTitle}>Looper</span>
              {LOOPER_ACTIONS.map((command) => (
                <MappingRow key={command} action={{ kind: 'looper', command }} />
              ))}
              <HoldNote />
            </div>
          )}

          <div className={styles.section} data-tour="midi-learn">
            <span className={styles.sectionTitle}>Preset Triggers</span>
            <div className={styles.addRow}>
              <input
                type="number"
                min={1}
                max={PRESET_SLOT_COUNT}
                value={jumpInput}
                onChange={(e) => setJumpInput(e.target.value)}
                className={styles.numberInput}
                aria-label="Preset number"
              />
              <HardwareButton
                label="Add & Learn"
                onClick={() => {
                  const n = Math.min(PRESET_SLOT_COUNT, Math.max(1, Number(jumpInput) || 1))
                  armLearn({ kind: 'scene', scene: n - 1 })
                }}
              />
            </div>
            {presetMappings.map((m) => (
              <MappingRow key={m.id} action={m.action} />
            ))}
          </div>

          {paramMappings.length > 0 && (
            <div className={styles.section}>
              <span className={styles.sectionTitle}>Parameter Mappings</span>
              {paramMappings.map((m) =>
                m.action.kind === 'param' ? (
                  <MappingRow
                    key={m.id}
                    action={m.action}
                    label={paramRowLabel(m.action, blocks)}
                  />
                ) : null,
              )}
            </div>
          )}
        </>
      )}

      <p className={styles.hint}>
        Only Note On, Control Change, and Program Change are used. Clock and other messages are
        ignored. Presses are detected on CC values 64 and above.
      </p>
      <HardwareButton
        label="Reset all mappings"
        variant="danger"
        className={styles.resetBtn}
        onClick={() => useMidiStore.getState().resetAll()}
      />
    </Dialog>
  )
}
