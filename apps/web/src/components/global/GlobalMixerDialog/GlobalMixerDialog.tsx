import { useEffect, useState } from 'react'
import { Dialog, HardwareButton, HardwareFader, HardwareKnob, Led, SelectField } from '@openaxe/ui'
import { gainDb } from '../../../effects/paramSchema'
import {
  GLOBAL_MIXER_CHANNELS,
  useGlobalMixerStore,
  type GlobalMixerChannelKey,
} from '../../../state/globalMixerStore'
import { useIOStore } from '../../../state/ioStore'
import { useTempoStore } from '../../../state/tempoStore'
import styles from './GlobalMixerDialog.module.css'

export interface GlobalMixerMeterRig {
  getGlobalMixerMeters?: () => Promise<{ channels: number[]; master: number } | null>
}

export interface GlobalMixerDialogProps {
  rig: GlobalMixerMeterRig | null
}

const CHANNEL_LABELS: Record<GlobalMixerChannelKey, string> = {
  rig: 'RIG',
  metronome: 'METRONOME',
  player: 'PLAYER',
  tabs: 'TABS',
}

const ZERO_METERS = { channels: [0, 0, 0, 0], master: 0 }

function formatPan(value: number): string {
  const percent = Math.round(Math.abs(value) * 100)
  if (percent === 0) return 'C'
  return `${value < 0 ? 'L' : 'R'}${percent}`
}

function PeakBar({ level, label }: { level: number; label: string }) {
  const pct = Math.min(100, Math.max(0, Math.round(Math.sqrt(Math.max(0, level)) * 100)))
  const hot = level >= 0.95
  return (
    <div
      className={styles.meterTrack}
      role="meter"
      aria-label={`${label} level`}
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={pct}
    >
      <div
        className={`${styles.meterFill} ${hot ? styles.meterHot : ''}`}
        style={{ height: `${pct}%` }}
      />
    </div>
  )
}

export function GlobalMixerDialog({ rig }: GlobalMixerDialogProps) {
  const isOpen = useGlobalMixerStore((s) => s.isOpen)
  const close = useGlobalMixerStore((s) => s.close)
  const channels = useGlobalMixerStore((s) => s.channels)
  const master = useGlobalMixerStore((s) => s.master)
  const setChannelLevel = useGlobalMixerStore((s) => s.setChannelLevel)
  const setChannelPan = useGlobalMixerStore((s) => s.setChannelPan)
  const setChannelMute = useGlobalMixerStore((s) => s.setChannelMute)
  const setChannelSolo = useGlobalMixerStore((s) => s.setChannelSolo)
  const setChannelOutputPort = useGlobalMixerStore((s) => s.setChannelOutputPort)
  const setMasterLevel = useGlobalMixerStore((s) => s.setMasterLevel)
  const setMasterMute = useGlobalMixerStore((s) => s.setMasterMute)
  const reset = useGlobalMixerStore((s) => s.reset)

  const metronomeOn = useTempoStore((s) => s.metronomeOn)
  const setMetronomeOn = useTempoStore((s) => s.setMetronomeOn)
  const railOutputs = useIOStore((s) => s.railOutputs)

  const [meters, setMeters] = useState<{ channels: number[]; master: number }>(ZERO_METERS)

  useEffect(() => {
    if (!isOpen || !rig?.getGlobalMixerMeters) {
      setMeters((prev) => (prev === ZERO_METERS ? prev : ZERO_METERS))
      return
    }
    let cancelled = false
    const poll = async () => {
      const m = await rig.getGlobalMixerMeters?.()
      if (!cancelled && m) setMeters(m)
    }
    void poll()
    const id = window.setInterval(() => void poll(), 50)
    return () => {
      cancelled = true
      window.clearInterval(id)
    }
  }, [isOpen, rig])

  const showCueRouting = railOutputs.length > 1

  return (
    <Dialog
      open={isOpen}
      onClose={close}
      title="GLOBAL MIXER"
      width="fit-content"
      mobilePresentation="sheet"
      data-tour="global-mixer-dialog"
      headerActions={
        <HardwareButton
          size="small"
          label="Reset"
          title="Reset all Global Mixer faders, pans, mutes, solos, and cue outputs"
          onClick={reset}
        />
      }
    >
      <div className={styles.strips}>
        {GLOBAL_MIXER_CHANNELS.map((key, idx) => {
          const ch = channels[key]
          const name = CHANNEL_LABELS[key]
          return (
            <div key={key} role="group" aria-label={name} className={styles.strip}>
              <div className={styles.header}>
                <span className={styles.name}>{name}</span>
                {key === 'metronome' && (
                  <HardwareButton
                    size="small"
                    label={metronomeOn ? 'ON' : 'OFF'}
                    active={metronomeOn}
                    tone="on"
                    aria-pressed={metronomeOn}
                    title="Toggle metronome click"
                    onClick={() => setMetronomeOn(!metronomeOn)}
                  />
                )}
              </div>

              <HardwareKnob
                label="Pan"
                value={ch.pan}
                min={-1}
                max={1}
                step={0.01}
                defaultValue={0}
                formatValue={formatPan}
                size={40}
                onChange={(v) => setChannelPan(key, v)}
              />

              <div className={styles.switches}>
                <HardwareButton
                  size="small"
                  label="M"
                  variant="danger"
                  active={ch.mute}
                  tone="on"
                  aria-label={`Mute ${name}`}
                  aria-pressed={ch.mute}
                  onClick={() => setChannelMute(key, !ch.mute)}
                />
                <HardwareButton
                  size="small"
                  label="S"
                  variant="success"
                  active={ch.solo}
                  tone="on"
                  aria-label={`Solo ${name}`}
                  aria-pressed={ch.solo}
                  onClick={() => setChannelSolo(key, !ch.solo)}
                />
              </div>

              {showCueRouting && key !== 'rig' && (
                <div className={styles.cueSelect}>
                  <SelectField
                    aria-label={`${name} output bus`}
                    title={`Route ${name} to an output bus`}
                    value={String(ch.outputPort)}
                    onChange={(e) => setChannelOutputPort(key, Number(e.target.value))}
                  >
                    {railOutputs.map((out) => (
                      <option key={out.port} value={String(out.port)}>
                        {out.label ? `OUT ${out.port + 1} (${out.label})` : `OUT ${out.port + 1}`}
                      </option>
                    ))}
                  </SelectField>
                </div>
              )}

              <div className={styles.levels}>
                <div className={styles.fader}>
                  <HardwareFader
                    label={`${name} level`}
                    hideLabel
                    size="large"
                    value={ch.level}
                    min={0}
                    max={1.5}
                    step={0.01}
                    snapTo={1}
                    formatValue={gainDb}
                    onChange={(v) => {
                      setChannelLevel(key, v)
                      if (key === 'metronome') {
                        useTempoStore.getState().setMetronomeVolume(Math.min(1, v))
                      }
                    }}
                  />
                </div>
                <PeakBar level={meters.channels[idx] ?? 0} label={name} />
              </div>
            </div>
          )
        })}

        <div role="group" aria-label="MASTER" className={`${styles.strip} ${styles.output}`}>
          <div className={styles.header}>
            <span className={styles.name}>MASTER</span>
            <Led on color={master.mute ? 'statusRed' : 'statusGreen'} />
          </div>

          <HardwareButton
            size="small"
            label="MUTE"
            variant="danger"
            active={master.mute}
            tone="on"
            aria-label="Master Mute"
            aria-pressed={master.mute}
            title="Mute all outputs"
            onClick={() => setMasterMute(!master.mute)}
          />

          <div className={styles.levels}>
            <div className={styles.fader}>
              <HardwareFader
                label="Master level"
                hideLabel
                size="large"
                value={master.level}
                min={0}
                max={1.5}
                step={0.01}
                snapTo={1}
                formatValue={gainDb}
                onChange={setMasterLevel}
              />
            </div>
            <PeakBar level={meters.master} label="MASTER" />
          </div>
        </div>
      </div>
    </Dialog>
  )
}
