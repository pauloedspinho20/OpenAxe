import { useId, useState } from 'react'
import { createPortal } from 'react-dom'
import { HardwareButton, HardwareFader, MetronomeIcon, Stepper } from '@openaxe/ui'
import {
  MAX_BPM,
  MAX_TIME_SIGNATURE_DENOMINATOR,
  MAX_TIME_SIGNATURE_NUMERATOR,
  MIN_BPM,
  MIN_TIME_SIGNATURE_DENOMINATOR,
  MIN_TIME_SIGNATURE_NUMERATOR,
  useTempoStore,
} from '../../../state/tempoStore'
import { useGlobalMixerStore } from '../../../state/globalMixerStore'
import { useTriggerMenu } from '../useTriggerMenu'
import styles from './TempoControl.module.css'

const formatBpm = (bpm: number) => (Number.isInteger(bpm) ? String(bpm) : bpm.toFixed(1))

/**
 * Typeable BPM readout. Edits a local draft and commits on Enter or blur
 * (clamped to the tempo range); Escape discards it. While not focused it just
 * mirrors the store, so a tap, a stepper click or another screen's change shows
 * immediately.
 */
function BpmField() {
  const bpm = useTempoStore((s) => s.bpm)
  const [draft, setDraft] = useState<string | null>(null)

  const commit = () => {
    if (draft !== null) {
      const parsed = Number.parseFloat(draft.replace(',', '.'))
      if (Number.isFinite(parsed)) useTempoStore.getState().setBpm(parsed)
    }
    setDraft(null)
  }

  return (
    <input
      className={styles.bpmInput}
      type="text"
      inputMode="decimal"
      aria-label="BPM"
      title={`Type a tempo (${MIN_BPM}–${MAX_BPM}) and press Enter`}
      value={draft ?? formatBpm(bpm)}
      onFocus={(e) => e.currentTarget.select()}
      onChange={(e) => setDraft(e.target.value.replace(/[^0-9.,]/g, '').slice(0, 5))}
      onBlur={commit}
      onKeyDown={(e) => {
        if (e.key === 'Enter') {
          commit()
          e.currentTarget.blur()
        } else if (e.key === 'Escape') {
          if (draft !== null) {
            e.preventDefault()
            e.stopPropagation()
            e.nativeEvent.stopPropagation()
            setDraft(null)
            e.currentTarget.blur()
          }
        } else if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
          e.preventDefault()
          setDraft(null)
          useTempoStore.getState().nudgeBpm((e.key === 'ArrowUp' ? 1 : -1) * (e.shiftKey ? 10 : 1))
        }
      }}
    />
  )
}

interface TimeSignaturePartInputProps {
  id: string
  value: number
  min: number
  max: number
  title: string
  onCommit: (next: number) => void
}

function TimeSignaturePartInput({
  id,
  value,
  min,
  max,
  title,
  onCommit,
}: TimeSignaturePartInputProps) {
  const [draft, setDraft] = useState<string | null>(null)

  const commit = () => {
    if (draft !== null && draft.length > 0) {
      const parsed = Number.parseInt(draft, 10)
      if (Number.isFinite(parsed)) onCommit(parsed)
    }
    setDraft(null)
  }

  return (
    <input
      id={id}
      className={styles.sigInput}
      type="text"
      inputMode="numeric"
      maxLength={2}
      title={title}
      value={draft ?? String(value)}
      onFocus={(e) => e.currentTarget.select()}
      onChange={(e) => {
        const cleaned = e.target.value.replace(/[^0-9]/g, '').slice(0, 2)
        setDraft(cleaned)
        if (cleaned.length > 0) {
          const parsed = Number.parseInt(cleaned, 10)
          if (Number.isFinite(parsed) && parsed >= min && parsed <= max) {
            onCommit(parsed)
          }
        }
      }}
      onBlur={commit}
      onKeyDown={(e) => {
        if (e.key === 'Enter') {
          commit()
          e.currentTarget.blur()
        } else if (e.key === 'Escape') {
          if (draft !== null) {
            e.preventDefault()
            e.stopPropagation()
            e.nativeEvent.stopPropagation()
            setDraft(null)
          }
        } else if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
          e.preventDefault()
          setDraft(null)
          onCommit(value + (e.key === 'ArrowUp' ? 1 : -1))
        }
      }}
    />
  )
}

/**
 * Header tempo control: metronome toggle button. Right-click or touch
 * long-press opens the Metronome context menu containing the BPM stepper,
 * tap tempo button, metronome volume fader, and arbitrary time signature inputs.
 */
export function TempoControl({ isMobile = false }: { isMobile?: boolean }) {
  const bpm = useTempoStore((s) => s.bpm)
  const metronomeOn = useTempoStore((s) => s.metronomeOn)
  const volume = useTempoStore((s) => s.metronomeVolume)
  const timeSignatureNumerator = useTempoStore((s) => s.timeSignatureNumerator)
  const timeSignatureDenominator = useTempoStore((s) => s.timeSignatureDenominator)
  const {
    nudgeBpm,
    tap,
    setMetronomeOn,
    setMetronomeVolume,
    setTimeSignatureNumerator,
    setTimeSignatureDenominator,
  } = useTempoStore.getState()

  const beatsId = useId()
  const noteId = useId()
  const { triggerRef, menuRef, position, triggerProps, consumeLongPress } = useTriggerMenu()

  return (
    <div className={styles.tempo} role="group" aria-label="Tempo">
      <div ref={triggerRef} className={styles.metroGroup}>
        <span className={styles.metroButtonWrap} {...triggerProps}>
          <HardwareButton
            label="Metro"
            icon={<MetronomeIcon size={isMobile ? 19 : 20} />}
            iconOnly
            size={isMobile ? 'small' : 'medium'}
            active={metronomeOn}
            tone="on"
            title={
              metronomeOn
                ? 'Stop metronome (right-click for tempo, volume & time signature)'
                : 'Start metronome (right-click for tempo, volume & time signature)'
            }
            onClick={() => {
              if (consumeLongPress()) return
              setMetronomeOn(!metronomeOn)
            }}
          />
        </span>
      </div>

      {position &&
        createPortal(
          <div
            ref={menuRef}
            role="dialog"
            aria-label="Metronome options"
            className={styles.metroMenu}
            style={{ left: position.x, top: position.y }}
          >
            <div className={styles.metroMenuHeader}>
              <span className={`label ${styles.metroMenuTitle}`}>Metronome</span>
              <span className={styles.metroSignatureBadge}>
                {timeSignatureNumerator}/{timeSignatureDenominator}
              </span>
            </div>

            <div className={styles.metroSection}>
              <span className={styles.controlLabel}>Tempo</span>
              <div className={styles.bpmRow}>
                <Stepper
                  label="BPM"
                  size="small"
                  className={styles.bpmStepper}
                  value={<BpmField />}
                  onDecrement={() => nudgeBpm(-1)}
                  onIncrement={() => nudgeBpm(1)}
                  decrementLabel="Decrease tempo"
                  incrementLabel="Increase tempo"
                  decrementText="−"
                  incrementText="+"
                  decrementDisabled={bpm <= MIN_BPM}
                  incrementDisabled={bpm >= MAX_BPM}
                />
                <HardwareButton
                  label="Tap"
                  size="small"
                  title="Tap tempo — tap at least twice in rhythm"
                  onClick={() => tap(performance.now())}
                />
              </div>
            </div>

            <div className={styles.metroSection}>
              <div className={styles.controlHeader}>
                <span className={styles.controlLabel}>Volume</span>
                <span className={styles.controlValue}>{Math.round(volume * 100)}%</span>
              </div>
              <div className={styles.faderRow}>
                <HardwareFader
                  label="Metronome volume"
                  orientation="horizontal"
                  hideLabel
                  value={volume}
                  min={0}
                  max={1}
                  step={0.01}
                  length={184}
                  onChange={(v) => {
                    setMetronomeVolume(v)
                    useGlobalMixerStore.getState().setChannelLevel('metronome', v)
                  }}
                />
              </div>
            </div>

            <div className={styles.metroSection}>
              <span className={styles.controlLabel}>Time signature</span>
              <div className={styles.sigRow}>
                <div className={styles.sigField}>
                  <label htmlFor={beatsId} className={styles.sigFieldLabel}>
                    Beats
                  </label>
                  <TimeSignaturePartInput
                    id={beatsId}
                    value={timeSignatureNumerator}
                    min={MIN_TIME_SIGNATURE_NUMERATOR}
                    max={MAX_TIME_SIGNATURE_NUMERATOR}
                    title={`Beats per bar (${MIN_TIME_SIGNATURE_NUMERATOR}–${MAX_TIME_SIGNATURE_NUMERATOR})`}
                    onCommit={setTimeSignatureNumerator}
                  />
                </div>
                <span className={styles.sigSlash} aria-hidden="true">
                  /
                </span>
                <div className={styles.sigField}>
                  <label htmlFor={noteId} className={styles.sigFieldLabel}>
                    Note
                  </label>
                  <TimeSignaturePartInput
                    id={noteId}
                    value={timeSignatureDenominator}
                    min={MIN_TIME_SIGNATURE_DENOMINATOR}
                    max={MAX_TIME_SIGNATURE_DENOMINATOR}
                    title={`Beat note unit (${MIN_TIME_SIGNATURE_DENOMINATOR}–${MAX_TIME_SIGNATURE_DENOMINATOR})`}
                    onCommit={setTimeSignatureDenominator}
                  />
                </div>
              </div>
            </div>
          </div>,
          document.body,
        )}
    </div>
  )
}
