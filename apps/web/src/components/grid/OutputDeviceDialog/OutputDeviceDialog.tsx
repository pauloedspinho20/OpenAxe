import { useEffect, useMemo } from 'react'
import { useIOStore, type OutputChannelMode } from '../../../state/ioStore'
import { useGraphStore } from '../../../state/graphStore'
import {
  buildOutputChannelOptions,
  channelModeUsedChannels,
  minRequiredChannels,
} from '../../../state/channelRouting'
import { MAX_RAIL_OUTPUTS, OUT_RAIL } from '../../../engine/gridConfig'
import { getShellKind } from '../../../native/openaxe'
import styles from './OutputDeviceDialog.module.css'
import { Dialog, HardwareButton, HelpIcon, InputField, Select, SelectField } from '@openaxe/ui'
import { LiveStereoMeter, type MeterAnalyser } from '../../global/LiveMeter/LiveMeter'
import { startTour } from '../../../onboarding/tourRunner'
import {
  BlockSpectrum,
  masterSpectrumSource,
  type MasterSpectrumRig,
} from '../BlockSpectrum/BlockSpectrum'

/** Fills the spectrum's 160px with segments as tall as the other meters'. */
const METER_SEGMENTS = 18

export interface OutputDeviceDialogProps {
  open: boolean
  onClose: () => void
  outputSelectionSupported: boolean
  /** The rig whose master bus feeds the spectrum; omit and the spectrum is hidden. */
  rig?: MasterSpectrumRig | null
  /** Left and right output taps, for the meter beside the spectrum. */
  analyserL?: MeterAnalyser | null
  analyserR?: MeterAnalyser | null
}

export function OutputDeviceDialog({
  open,
  onClose,
  rig,
  analyserL = null,
  analyserR = null,
}: OutputDeviceDialogProps) {
  // Closed, it doesn't follow the store: a Trim or level drag must not re-render it.
  const io = useIOStore((s) => (open ? s : null)) ?? useIOStore.getState()
  const edges = useGraphStore((s) => s.edges)
  const masterMuted = useGraphStore((s) => s.masterMuted)
  const setMasterMuted = useGraphStore((s) => s.setMasterMuted)
  const isPluginShell = getShellKind() === 'plugin'

  useEffect(() => {
    if (!open) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [open, onClose])

  const source = useMemo(() => (open && rig ? masterSpectrumSource(rig) : null), [open, rig])
  const channelOptions = buildOutputChannelOptions(io.maxOutputChannels)

  // Detect shared physical output channels across active output ports.
  const sharedChannels = useMemo(() => {
    const counts = new Map<number, number>()
    for (const out of io.railOutputs) {
      for (const ch of channelModeUsedChannels(out.channel)) {
        counts.set(ch, (counts.get(ch) ?? 0) + 1)
      }
    }
    const dupes = new Set<number>()
    for (const [ch, count] of counts) {
      if (count > 1) dupes.add(ch)
    }
    return dupes
  }, [io.railOutputs])

  const handleRemoveOutput = (port: number) => {
    const isCabled = edges.some((e) => e.to.blockId === OUT_RAIL && e.to.port === port)
    if (
      isCabled &&
      !window.confirm(`OUT ${port + 1} has a cable attached. Remove this output port?`)
    ) {
      return
    }
    io.removeRailOutput(port)
  }

  return (
    <Dialog
      open={open}
      onClose={onClose}
      title="Output"
      width="min(720px, 94vw)"
      mobilePresentation="sheet"
      data-tour="output-dialog"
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
      <div className={styles.row}>
        <Select
          label="Device"
          value={io.outputDeviceId}
          onChange={(e) => io.setOutputDevice(e.target.value)}
        >
          <option value="">Default output</option>
          {io.outputDevices.map((d) => (
            <option key={d.deviceId} value={d.deviceId}>
              {d.label}
            </option>
          ))}
        </Select>
        <HardwareButton
          label="MUTE"
          variant="danger"
          active={masterMuted}
          tone="on"
          title="Mute preset output (the spectrum below keeps showing the signal)"
          onClick={() => setMasterMuted(!masterMuted)}
        />
      </div>

      {!isPluginShell && (
        <div className={styles.portsSection} data-tour="output-ports">
          <div className={styles.portsHeader}>
            <span className="label">
              Outputs ({io.railOutputs.length}/{MAX_RAIL_OUTPUTS})
            </span>
            {io.railOutputs.length < MAX_RAIL_OUTPUTS && (
              <HardwareButton size="small" label="+ Add Output" onClick={io.addRailOutput} />
            )}
          </div>
          <div className={styles.portList}>
            {io.railOutputs.map((outCfg) => {
              const unavailable = minRequiredChannels(outCfg.channel) > io.maxOutputChannels
              const hasShared = channelModeUsedChannels(outCfg.channel).some((ch) =>
                sharedChannels.has(ch),
              )
              return (
                <div key={outCfg.port} className={styles.portRow}>
                  <div className={styles.portTop}>
                    <span className={styles.portBadge}>OUT {outCfg.port + 1}</span>
                    <SelectField
                      className={styles.portSelectWrap}
                      aria-label={`OUT ${outCfg.port + 1} channel`}
                      value={outCfg.channel}
                      onChange={(e) =>
                        io.updateRailOutput(outCfg.port, {
                          channel: e.target.value as OutputChannelMode,
                        })
                      }
                    >
                      {channelOptions.map((opt) => (
                        <option key={opt.value} value={opt.value}>
                          {opt.label}
                        </option>
                      ))}
                    </SelectField>
                    <InputField
                      type="text"
                      className={styles.portLabelInput}
                      placeholder="Label"
                      maxLength={18}
                      aria-label={`OUT ${outCfg.port + 1} label`}
                      value={outCfg.label}
                      onChange={(e) => io.updateRailOutput(outCfg.port, { label: e.target.value })}
                    />
                    <label className={styles.levelWrap}>
                      <span>Lvl</span>
                      <input
                        type="range"
                        min={0}
                        max={1.5}
                        step={0.01}
                        aria-label={`OUT ${outCfg.port + 1} level`}
                        value={outCfg.level}
                        onChange={(e) =>
                          io.updateRailOutput(outCfg.port, { level: Number(e.target.value) })
                        }
                      />
                      <span>{Math.round(outCfg.level * 100)}%</span>
                    </label>
                    <HardwareButton
                      size="small"
                      label="M"
                      variant="danger"
                      active={outCfg.muted}
                      tone="on"
                      aria-label={`Mute OUT ${outCfg.port + 1}`}
                      onClick={() => io.updateRailOutput(outCfg.port, { muted: !outCfg.muted })}
                    />
                    {io.railOutputs.length > 1 && (
                      <HardwareButton
                        size="small"
                        label="Lowest latency"
                        active={outCfg.lowLatency}
                        tone="on"
                        ariaLabel={`Lowest latency on OUT ${outCfg.port + 1}`}
                        title="Off: this output waits so that all outputs play in time. On: it plays as early as it can, and no other output waits for it."
                        onClick={() =>
                          io.updateRailOutput(outCfg.port, { lowLatency: !outCfg.lowLatency })
                        }
                      />
                    )}
                    {outCfg.port > 0 && (
                      <HardwareButton
                        size="small"
                        label="×"
                        aria-label={`Remove OUT ${outCfg.port + 1}`}
                        onClick={() => handleRemoveOutput(outCfg.port)}
                      />
                    )}
                  </div>
                  {(unavailable || hasShared) && (
                    <div className={styles.portSub}>
                      {unavailable && (
                        <span className={styles.warnBadge}>Unavailable on current device</span>
                      )}
                      {hasShared && (
                        <span className={styles.warnBadge}>Shared physical channel (summed)</span>
                      )}
                    </div>
                  )}
                </div>
              )
            })}
          </div>
        </div>
      )}

      {rig && (
        <BlockSpectrum
          source={source}
          meter={
            <LiveStereoMeter
              label="Output level, left and right"
              variant="ultraLarge"
              segments={METER_SEGMENTS}
              analyserL={open ? analyserL : null}
              analyserR={open ? analyserR : null}
            />
          }
        />
      )}
    </Dialog>
  )
}
