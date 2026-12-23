import { useEffect } from 'react'
import { useIOStore, type InputChannelMode } from '../../../state/ioStore'
import { useGraphStore } from '../../../state/graphStore'
import { useDIAuditionStore } from '../../../state/diAuditionStore'
import { DI_SAMPLES } from '../../../diSamples'
import type { AudioEngineState, AudioEngineActions } from '../../../hooks/useAudioEngine'
import { getShellKind } from '../../../native/openaxe'
import { buildInputChannelOptions, minRequiredChannels } from '../../../state/channelRouting'
import { IN_RAIL, MAX_RAIL_INPUTS } from '../../../engine/gridConfig'
import { MicFeedbackNotice } from '../../global/MicFeedbackNotice/MicFeedbackNotice'
import {
  Dialog,
  SelectField,
  InputField,
  ErrorText,
  Hint,
  HardwareButton,
  HelpIcon,
} from '@openaxe/ui'
import { startTour } from '../../../onboarding/tourRunner'
import { PauseIcon, PlayIcon } from '../../../../../../packages/ui/src/icons/GeneraIcons'
import styles from './InputDeviceDialog.module.css'

export interface InputDeviceDialogProps {
  open: boolean
  onClose: () => void
  engine: AudioEngineState & AudioEngineActions
}

export function InputDeviceDialog({ open, onClose, engine }: InputDeviceDialogProps) {
  // Closed, it doesn't follow the store: a Trim or level drag must not re-render it.
  const io = useIOStore((s) => (open ? s : null)) ?? useIOStore.getState()
  const edges = useGraphStore((s) => s.edges)
  const { selectedId, setSelectedId } = useDIAuditionStore()
  const diPlaying = engine.diPlaying ?? false
  const diError = engine.diError ?? null
  const diSampleId = engine.diSampleId ?? null
  const engineReady = engine.status === 'ready'
  const playDI = engine.playDI
  const stopDI = engine.stopDI
  const isPluginShell = getShellKind() === 'plugin'

  useEffect(() => {
    if (!open) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [open, onClose])

  useEffect(() => {
    if (engine.status !== 'ready' && diPlaying) stopDI?.()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [engine.status])

  const guitarSamples = DI_SAMPLES.filter((s) => s.instrument === 'guitar')
  const bassSamples = DI_SAMPLES.filter((s) => s.instrument === 'bass')

  const effectiveSelected = selectedId ?? diSampleId ?? 'guitar-clean'
  const canPlay = engineReady && !!effectiveSelected && !!playDI && !!stopDI
  const channelOptions = buildInputChannelOptions(io.maxInputChannels)
  const multiMode = !isPluginShell && io.railInputs.length > 1

  const handleSelectChange = (e: React.ChangeEvent<HTMLSelectElement>) => {
    const id = e.target.value || null
    setSelectedId(id as typeof selectedId)
    if (diPlaying && id && playDI) {
      void playDI(id)
    }
  }

  const handlePlayPause = () => {
    if (diPlaying) {
      stopDI?.()
    } else if (effectiveSelected && playDI) {
      void playDI(effectiveSelected)
    }
  }

  const handleRemovePort = (port: number) => {
    const isCabled = edges.some((e) => e.from.blockId === IN_RAIL && e.from.port === port)
    if (
      isCabled &&
      !window.confirm(`IN ${port + 1} has cables attached. Remove this input port?`)
    ) {
      return
    }
    io.removeRailInput(port)
  }

  return (
    <Dialog
      open={open}
      onClose={onClose}
      title="Input"
      width="min(420px, 92vw)"
      mobilePresentation="sheet"
      data-tour="input-dialog"
      headerActions={
        <HardwareButton
          size="small"
          icon={<HelpIcon size={14} />}
          iconOnly
          label="Tour this dialog"
          title="Tour Audio I/O & Tuner"
          onClick={() => void startTour('audio-io')}
        />
      }
    >
      {!isPluginShell && (
        <SelectField
          label="Device"
          value={io.inputDeviceId}
          onChange={(e) => io.setInputDevice(e.target.value)}
        >
          <option value="">Default input</option>
          {io.inputDevices.map((d) => (
            <option key={d.deviceId} value={d.deviceId}>
              {d.label}
            </option>
          ))}
        </SelectField>
      )}
      {!isPluginShell && <MicFeedbackNotice />}

      {isPluginShell ? (
        <SelectField
          label="Channel"
          value={io.inputChannel}
          onChange={(e) => io.setInputChannel(e.target.value as InputChannelMode)}
        >
          <option value="l">Ch 1</option>
          <option value="r">Ch 2</option>
          <option value="stereo">Stereo</option>
          <option value="sum">Ch 1+2</option>
        </SelectField>
      ) : (
        <div className={styles.portsSection} data-tour="input-ports">
          <div className={styles.portsHeader}>
            <span className="label">
              Inputs ({io.railInputs.length}/{MAX_RAIL_INPUTS})
            </span>
            {io.railInputs.length < MAX_RAIL_INPUTS && (
              <HardwareButton size="small" label="+ Add Input" onClick={io.addRailInput} />
            )}
          </div>
          <div className={styles.portList}>
            {io.railInputs.map((portCfg) => {
              const unavailable = minRequiredChannels(portCfg.channel) > io.maxInputChannels
              return (
                <div key={portCfg.port} className={styles.portRow}>
                  <div className={styles.portTop}>
                    <span className={styles.portBadge}>IN {portCfg.port + 1}</span>
                    <div className={styles.portSelectWrap}>
                      <SelectField
                        aria-label={`IN ${portCfg.port + 1} channel`}
                        value={portCfg.channel}
                        onChange={(e) =>
                          io.updateRailInput(portCfg.port, {
                            channel: e.target.value as InputChannelMode,
                          })
                        }
                      >
                        {channelOptions.map((opt) => (
                          <option key={opt.value} value={opt.value}>
                            {opt.label}
                          </option>
                        ))}
                      </SelectField>
                    </div>
                    <InputField
                      type="text"
                      className={styles.portLabelInput}
                      placeholder="Label"
                      maxLength={18}
                      aria-label={`IN ${portCfg.port + 1} label`}
                      value={portCfg.label}
                      onChange={(e) => io.updateRailInput(portCfg.port, { label: e.target.value })}
                    />
                    <HardwareButton
                      size="small"
                      label="M"
                      variant="danger"
                      active={portCfg.muted}
                      tone="on"
                      aria-label={`Mute IN ${portCfg.port + 1}`}
                      onClick={() => io.updateRailInput(portCfg.port, { muted: !portCfg.muted })}
                    />
                    {portCfg.port > 0 && (
                      <HardwareButton
                        size="small"
                        label="×"
                        aria-label={`Remove IN ${portCfg.port + 1}`}
                        onClick={() => handleRemovePort(portCfg.port)}
                      />
                    )}
                  </div>
                  {(portCfg.port > 0 || unavailable) && (
                    <div className={styles.portSub}>
                      {portCfg.port > 0 && (
                        <label className={styles.trimWrap}>
                          <span>Trim</span>
                          <input
                            type="range"
                            min={0}
                            max={2}
                            step={0.01}
                            value={portCfg.trim}
                            onChange={(e) =>
                              io.updateRailInput(portCfg.port, { trim: Number(e.target.value) })
                            }
                          />
                          <span>{Math.round(portCfg.trim * 100)}%</span>
                        </label>
                      )}
                      {unavailable && (
                        <span className={styles.warnBadge}>Unavailable on current device</span>
                      )}
                    </div>
                  )}
                </div>
              )
            })}
          </div>
          {multiMode && (
            <SelectField
              label="Tuner / DI Target"
              value={String(io.tunerInputPort)}
              onChange={(e) => io.setTunerInputPort(Number(e.target.value))}
            >
              {io.railInputs.map((p) => (
                <option key={p.port} value={String(p.port)}>
                  {p.label ? `IN ${p.port + 1} (${p.label})` : `IN ${p.port + 1}`}
                </option>
              ))}
            </SelectField>
          )}
        </div>
      )}

      {/* DI audition — bundled samples that loop through the rig, muting live mic */}
      <SelectField
        label="DI Sample"
        value={effectiveSelected}
        onChange={handleSelectChange}
        disabled={!engineReady}
        title={DI_SAMPLES.find((s) => s.id === effectiveSelected)?.description}
      >
        <optgroup label="Guitar">
          {guitarSamples.map((s) => (
            <option key={s.id} value={s.id}>
              {s.label}
            </option>
          ))}
        </optgroup>
        <optgroup label="Bass">
          {bassSamples.map((s) => (
            <option key={s.id} value={s.id}>
              {s.label}
            </option>
          ))}
        </optgroup>
      </SelectField>

      <HardwareButton
        label={diPlaying ? 'Pause' : 'Play'}
        icon={diPlaying ? <PauseIcon /> : <PlayIcon />}
        onClick={handlePlayPause}
        disabled={!canPlay}
        active={diPlaying}
        tone="on"
        aria-pressed={diPlaying}
        aria-label={diPlaying ? 'Pause DI sample' : 'Play DI sample'}
        title={
          !engineReady
            ? 'Engine not ready'
            : diPlaying
              ? 'Pause — restores live input'
              : 'Play — mutes live input, loops through rig'
        }
      ></HardwareButton>

      {diPlaying && <Hint>Playing DI — live input muted</Hint>}
      {diError && <ErrorText>{diError}</ErrorText>}
    </Dialog>
  )
}
