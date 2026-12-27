import { memo, useCallback, useEffect } from 'react'
import { create } from 'zustand'
import {
  Dialog,
  HardwareButton,
  HardwareFader,
  HardwareKnob,
  HelpIcon,
  Led,
  levelToPeakDb,
  SelectField,
  UltraLargeMeter,
} from '@openaxe/ui'
import { gainDb } from '../../../effects/paramSchema'
import {
  GLOBAL_MIXER_CHANNELS,
  useGlobalMixerStore,
  type GlobalMixerChannelKey,
} from '../../../state/globalMixerStore'
import { onFrame } from '../../../hooks/frameLoop'
import { useMediaStore } from '../../../media/mediaStore'
import { useIOStore } from '../../../state/ioStore'
import { useTempoStore } from '../../../state/tempoStore'
import { startTour } from '../../../onboarding/tourRunner'
import type { GlobalMixerPeaks } from '../../../engine/RigWorkletNode'
import { createMeterBallistics } from '../LiveMeter/meterBallistics'
import { createStereoDetector } from './stereoDetector'
import styles from './GlobalMixerDialog.module.css'

export interface GlobalMixerMeterRig {
  getGlobalMixerMeters?: () => Promise<GlobalMixerPeaks | null>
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

interface StripReading {
  left: number
  /** Undefined while the channel is mono. */
  right: number | undefined
  /** The loudest peak of the last second, on either side. */
  held: number
}

const SILENT: StripReading = { left: 0, right: undefined, held: 0 }
const SILENT_METERS = {
  channels: GLOBAL_MIXER_CHANNELS.map(() => SILENT),
  // The master is the stereo output, so it always shows both sides.
  master: { ...SILENT, right: 0 } as StripReading,
}

const clampLevel = (level: number) => Math.min(1, Math.max(0, level))

/** One strip's meter: feed it both peaks on every frame. */
function createStripMeter(alwaysStereo = false) {
  const nextLeft = createMeterBallistics()
  const nextRight = createMeterBallistics()
  const isStereo = createStereoDetector()
  return ([left, right]: [number, number], now: number): StripReading => {
    const l = nextLeft(left, now)
    const r = nextRight(right, now)
    const held = Math.max(l.held, r.held)
    return isStereo(left, right, now) || alwaysStereo
      ? { left: l.level, right: r.level, held }
      : { left: Math.max(l.level, r.level), right: undefined, held }
  }
}

// Updated on every frame, so only the meters themselves subscribe to it.
const useMixerMeters = create<{ channels: StripReading[]; master: StripReading }>()(
  () => SILENT_METERS,
)

function formatPan(value: number): string {
  const percent = Math.round(Math.abs(value) * 100)
  if (percent === 0) return 'C'
  return `${value < 0 ? 'L' : 'R'}${percent}`
}

function ChannelMeter({ index, label }: { index: number | 'master'; label: string }) {
  const { left, right, held } = useMixerMeters((s) =>
    index === 'master' ? s.master : (s.channels[index] ?? SILENT),
  )
  const percent = (level: number) => Math.round(clampLevel(level) * 100)
  return (
    <div
      className={styles.meter}
      role="meter"
      aria-label={`${label} level`}
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={percent(Math.max(left, right ?? 0))}
      aria-valuetext={
        right === undefined
          ? `${percent(left)}%`
          : `Left ${percent(left)}%, right ${percent(right)}%`
      }
    >
      <UltraLargeMeter level={left} levelR={right} valueLabel={levelToPeakDb(Math.min(1, held))} />
    </div>
  )
}

const ChannelStrip = memo(function ChannelStrip({
  channel: key,
  index,
}: {
  channel: GlobalMixerChannelKey
  index: number
}) {
  const ch = useGlobalMixerStore((s) => s.channels[key])
  const { setChannelLevel, setChannelPan, setChannelMute, setChannelSolo, setChannelOutputPort } =
    useGlobalMixerStore.getState()
  const setLevel = useCallback((v: number) => setChannelLevel(key, v), [key, setChannelLevel])
  const setPan = useCallback((v: number) => setChannelPan(key, v), [key, setChannelPan])
  const metronomeOn = useTempoStore((s) => s.metronomeOn)
  const setMetronomeOn = useTempoStore((s) => s.setMetronomeOn)
  const railOutputs = useIOStore((s) => s.railOutputs)
  const showCueRouting = railOutputs.length > 1
  const name = CHANNEL_LABELS[key]

  return (
    <div role="group" aria-label={name} className={styles.strip} data-tour={`mixer-${key}`}>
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
        size={56}
        onChange={setPan}
      />

      <div className={styles.switches}>
        <HardwareButton
          size="small"
          label="M"
          variant="danger"
          active={ch.mute}
          tone="on"
          ariaLabel={`Mute ${name}`}
          aria-pressed={ch.mute}
          onClick={() => setChannelMute(key, !ch.mute)}
        />
        <HardwareButton
          size="small"
          label="S"
          variant="success"
          active={ch.solo}
          tone="on"
          ariaLabel={`Solo ${name}`}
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
            onChange={setLevel}
          />
        </div>
        <ChannelMeter index={index} label={name} />
      </div>
    </div>
  )
})

function MasterStrip() {
  const master = useGlobalMixerStore((s) => s.master)
  const { setMasterLevel, setMasterMute, setLimiter } = useGlobalMixerStore.getState()

  return (
    <div
      role="group"
      aria-label="MASTER"
      className={`${styles.strip} ${styles.output}`}
      data-tour="mixer-master"
    >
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
        ariaLabel="Master Mute"
        aria-pressed={master.mute}
        title="Mute all outputs"
        onClick={() => setMasterMute(!master.mute)}
      />

      <HardwareButton
        size="small"
        label="LIMITER"
        active={master.limiter}
        tone="on"
        aria-pressed={master.limiter}
        title="Keep every output below -1 dB, so that loud peaks do not clip. Adds about 1 ms of delay."
        onClick={() => setLimiter(!master.limiter)}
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
        <ChannelMeter index="master" label="MASTER" />
      </div>
    </div>
  )
}

/** Embeds play in their provider's iframe, so the PLAYER strip can only do so much. */
function EmbedNote() {
  const provider = useMediaStore((s) => s.items.find((i) => i.id === s.activeId)?.embed?.provider)
  if (!provider) return null
  return (
    <p className={styles.note}>
      {provider === 'youtube'
        ? 'YouTube plays outside the audio engine. PLAYER level, mute and solo control it, but it has no meter, pan or output routing.'
        : 'Spotify plays outside the audio engine, so the mixer cannot meter or control it.'}
    </p>
  )
}

export function GlobalMixerDialog({ rig }: GlobalMixerDialogProps) {
  const isOpen = useGlobalMixerStore((s) => s.isOpen)
  const close = useGlobalMixerStore((s) => s.close)
  const reset = useGlobalMixerStore((s) => s.reset)

  useEffect(() => {
    if (!isOpen || !rig?.getGlobalMixerMeters) {
      useMixerMeters.setState(SILENT_METERS)
      return
    }
    let cancelled = false
    // The engine is asked 20 times a second; the bars move on every frame in between.
    let peaks: GlobalMixerPeaks = { channels: [], master: [0, 0] }
    const poll = async () => {
      const m = await rig.getGlobalMixerMeters?.()
      if (!cancelled && m) peaks = m
    }
    void poll()
    const id = window.setInterval(() => void poll(), 50)
    const nextChannels = GLOBAL_MIXER_CHANNELS.map(() => createStripMeter())
    const nextMaster = createStripMeter(true)
    const stopDrawing = onFrame((now) => {
      useMixerMeters.setState({
        channels: nextChannels.map((next, i) => next(peaks.channels[i] ?? [0, 0], now)),
        master: nextMaster(peaks.master, now),
      })
    })
    return () => {
      cancelled = true
      window.clearInterval(id)
      stopDrawing()
    }
  }, [isOpen, rig])

  return (
    <Dialog
      open={isOpen}
      onClose={close}
      title="GLOBAL MIXER"
      width="fit-content"
      mobilePresentation="sheet"
      data-tour="global-mixer-dialog"
      headerActions={
        <>
          <HardwareButton
            size="small"
            label="Reset"
            title="Reset all Global Mixer faders, pans, mutes, solos, cue outputs, and the limiter"
            onClick={reset}
          />
          <HardwareButton
            size="small"
            icon={<HelpIcon size={14} />}
            iconOnly
            label="Tour this dialog"
            title="Tour Global Mixer"
            onClick={() => void startTour('global-mixer')}
          />
        </>
      }
    >
      <div className={styles.strips} data-tour="mixer-strips">
        {GLOBAL_MIXER_CHANNELS.map((key, index) => (
          <ChannelStrip key={key} channel={key} index={index} />
        ))}
        <MasterStrip />
      </div>
      <EmbedNote />
    </Dialog>
  )
}
