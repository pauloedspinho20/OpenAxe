import { useCallback, useEffect, useRef, useState } from 'react'
import {
  ErrorText,
  HardwareButton,
  Hint,
  InputField,
  MiniMeter,
  PauseIcon,
  PlayIcon,
  SelectField,
  toast,
} from '@openaxe/ui'
import type { DIRecordingProgress } from '../../../audio/diRecorder'
import { MAX_DI_SECONDS, type DIRecording } from '../../../diRecordings'
import { DI_SAMPLES, getDISample } from '../../../diSamples'
import type { AudioEngineActions, AudioEngineState } from '../../../hooks/useAudioEngine'
import { getShellKind } from '../../../native/openaxe'
import { useDIAuditionStore } from '../../../state/diAuditionStore'
import {
  deleteDIRecording,
  refreshDIRecordings,
  renameDIRecording,
  saveDITake,
  useDIRecordingStore,
} from '../../../state/diRecordingStore'
import styles from './InputDeviceDialog.module.css'

/** Below this (-60 dBFS) a take is only noise. */
const SILENT_PEAK = 0.001
const CLIP_PEAK = 0.999

const formatTime = (seconds: number) =>
  `${Math.floor(seconds / 60)}:${String(Math.floor(seconds % 60)).padStart(2, '0')}`

const errorText = (e: unknown) => (e instanceof Error ? e.message : String(e))

/** DI audition: samples and the user's own takes loop through the rig, muting the live input. */
export function DISection({
  open,
  engine,
}: {
  open: boolean
  engine: AudioEngineState & AudioEngineActions
}) {
  const { selectedId, setSelectedId } = useDIAuditionStore()
  const recordings = useDIRecordingStore((s) => s.recordings)
  const [progress, setProgress] = useState<DIRecordingProgress | null>(null)
  const [saving, setSaving] = useState(false)
  const [asking, setAsking] = useState<
    { what: 'rename'; name: string } | { what: 'delete' } | null
  >(null)

  const { playDI, stopDI, recordDI, stopDIRecording } = engine
  const playing = engine.diPlaying ?? false
  const ready = engine.status === 'ready'
  const busy = progress !== null || saving
  const selected = recordings?.find((r) => r.id === selectedId)

  const openRef = useRef(open)
  useEffect(() => {
    openRef.current = open
    if (!open) return
    refreshDIRecordings().catch(() => toast.error('Your DI recordings could not be read.'))
    // Closing the dialog ends the recording, and `record` saves it.
    return () => stopDIRecording?.()
  }, [open, stopDIRecording])

  useEffect(() => {
    if (!ready && playing) stopDI?.()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ready])

  const select = (id: string) => {
    setAsking(null)
    setSelectedId(id)
    if (playing) void playDI?.(id)
  }

  const record = useCallback(async () => {
    setAsking(null)
    setProgress({ seconds: 0, peak: 0 })
    try {
      const take = await recordDI(setProgress)
      setSaving(true)
      if (!take) return
      const saved = await saveDITake(take)
      if (take.peak < SILENT_PEAK) {
        toast.warning(`“${saved.name}” is silent`, {
          description: 'Check the input device and channel, then record again.',
        })
      } else if (take.peak >= CLIP_PEAK) {
        toast.warning(`“${saved.name}” clips`, {
          description: 'Lower the gain on your interface, then record again.',
        })
      } else if (!openRef.current) {
        // Open, the dialog shows the new recording itself.
        toast.success(`Saved “${saved.name}”`)
      }
    } catch (e) {
      toast.error('The DI recording was not saved', { description: errorText(e) })
    } finally {
      setProgress(null)
      setSaving(false)
    }
  }, [recordDI])

  const rename = (recording: DIRecording, name: string) => {
    if (!name) return
    setAsking(null)
    renameDIRecording(recording, name).catch((e: unknown) =>
      toast.error(`“${recording.name}” was not renamed`, { description: errorText(e) }),
    )
  }

  const remove = (recording: DIRecording) => {
    setAsking(null)
    if (playing) stopDI?.()
    deleteDIRecording(recording.id).catch((e: unknown) =>
      toast.error(`“${recording.name}” was not deleted`, { description: errorText(e) }),
    )
  }

  const samples = (instrument: 'guitar' | 'bass') =>
    DI_SAMPLES.filter((s) => s.instrument === instrument).map((s) => (
      <option key={s.id} value={s.id}>
        {s.label}
      </option>
    ))

  return (
    <div className={styles.diSection} data-tour="input-di">
      <SelectField
        label="DI Sample"
        value={selectedId}
        onChange={(e) => select(e.target.value)}
        disabled={!ready || busy}
        title={selected?.name ?? getDISample(selectedId)?.description}
      >
        {recordings && recordings.length > 0 && (
          <optgroup label="Your recordings">
            {recordings.map((r) => (
              <option key={r.id} value={r.id}>
                {`${r.name} (${formatTime(r.seconds)})`}
              </option>
            ))}
          </optgroup>
        )}
        <optgroup label="Guitar">{samples('guitar')}</optgroup>
        <optgroup label="Bass">{samples('bass')}</optgroup>
      </SelectField>

      <div className={styles.diActions}>
        <HardwareButton
          label={playing ? 'Pause' : 'Play'}
          icon={playing ? <PauseIcon /> : <PlayIcon />}
          onClick={() => (playing ? stopDI?.() : void playDI?.(selectedId))}
          disabled={!ready || !playDI || busy}
          active={playing}
          tone="on"
          title={
            !ready
              ? 'Engine not ready'
              : playing
                ? 'Pause: restores live input'
                : 'Play: mutes live input, loops through rig'
          }
        />
        {/* In a plugin the DAW records. */}
        {getShellKind() !== 'plugin' && (
          <HardwareButton
            label={progress ? 'Stop' : 'Record'}
            variant="danger"
            active={progress !== null}
            onClick={() => (progress ? stopDIRecording() : void record())}
            disabled={!ready || !recordDI || !engine.micGranted || saving}
            title={
              !ready
                ? 'Engine not ready'
                : !engine.micGranted
                  ? 'Connect an input to record'
                  : 'Records your dry input while you hear the rig'
            }
          />
        )}
        {selected && !busy && !asking && (
          <>
            <HardwareButton
              label="Rename"
              ariaLabel={`Rename ${selected.name}`}
              onClick={() => setAsking({ what: 'rename', name: selected.name })}
            />
            <HardwareButton
              label="Delete"
              ariaLabel={`Delete ${selected.name}`}
              onClick={() => setAsking({ what: 'delete' })}
            />
          </>
        )}
      </div>

      {selected && asking?.what === 'rename' && (
        <form
          className={styles.diActions}
          onSubmit={(e) => {
            e.preventDefault()
            rename(selected, asking.name.trim())
          }}
        >
          <InputField
            className={styles.diName}
            autoFocus
            maxLength={60}
            value={asking.name}
            aria-label="Recording name"
            autoComplete="off"
            onFocus={(e) => e.target.select()}
            onChange={(e) => setAsking({ what: 'rename', name: e.target.value })}
            onKeyDown={(e) => {
              if (e.key !== 'Escape' || e.nativeEvent.isComposing) return
              e.preventDefault()
              e.stopPropagation()
              setAsking(null)
            }}
          />
          <HardwareButton
            type="submit"
            variant="accent"
            label="Save"
            disabled={!asking.name.trim()}
          />
          <HardwareButton label="Cancel" onClick={() => setAsking(null)} />
        </form>
      )}
      {selected && asking?.what === 'delete' && (
        <div className={styles.diActions}>
          <span className={styles.diQuestion}>
            Delete “{selected.name}”? This cannot be undone.
          </span>
          <HardwareButton variant="danger" label="Delete" onClick={() => remove(selected)} />
          <HardwareButton label="Cancel" onClick={() => setAsking(null)} />
        </div>
      )}

      {progress && (
        <div className={styles.diActions}>
          <span className={styles.diTime}>
            {formatTime(progress.seconds)} / {formatTime(MAX_DI_SECONDS)}
          </span>
          <MiniMeter level={progress.peak} title="Input level" />
        </div>
      )}
      {progress && <Hint>Recording your dry input. It is saved when you stop.</Hint>}
      {playing && <Hint>Playing DI. Live input muted.</Hint>}
      {engine.diError && <ErrorText>{engine.diError}</ErrorText>}
    </div>
  )
}
