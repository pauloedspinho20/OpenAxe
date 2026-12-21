import { useMemo, useState } from 'react'
import { HardwareButton, SelectField } from '@openaxe/ui'
import { useStudioStore } from './studioStore'
import type { StudioMidiTarget, StudioTrack } from './types'
import styles from './PianoRollPanel.module.css'

const NOTE_NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B']
const SCALE_INTERVALS: Record<string, number[]> = {
  chromatic: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11],
  major: [0, 2, 4, 5, 7, 9, 11],
  minor: [0, 2, 3, 5, 7, 8, 10],
  pentatonicMinor: [0, 3, 5, 7, 10],
}

const DRUM_ROWS = [
  { pitch: 49, label: 'Crash' },
  { pitch: 51, label: 'Ride' },
  { pitch: 46, label: 'Open HH' },
  { pitch: 42, label: 'Closed HH' },
  { pitch: 48, label: 'Hi Tom' },
  { pitch: 45, label: 'Mid Tom' },
  { pitch: 43, label: 'Floor Tom' },
  { pitch: 38, label: 'Snare' },
  { pitch: 36, label: 'Kick' },
]

const PIANO_PITCHES = Array.from({ length: 25 }, (_, i) => 72 - i) // C5 down to C3
const TOTAL_STEPS = 32 // 8 beats at 1/16 or 16 beats at 1/8

export interface PianoRollPanelProps {
  track: StudioTrack
}

export function PianoRollPanel({ track }: PianoRollPanelProps) {
  const addMidiNote = useStudioStore((s) => s.addMidiNote)
  const deleteMidiNote = useStudioStore((s) => s.deleteMidiNote)
  const quantizeTrackMidi = useStudioStore((s) => s.quantizeTrackMidi)
  const updateTrack = useStudioStore((s) => s.updateTrack)

  const [scaleRoot, setScaleRoot] = useState(0) // C
  const [scaleKind, setScaleKind] = useState<keyof typeof SCALE_INTERVALS>('minor')
  const [stepBeats, setStepBeats] = useState(0.5) // 1/8 note default
  const [velocity, setVelocity] = useState(100)

  const scaleSet = useMemo(() => {
    const intervals = SCALE_INTERVALS[scaleKind] ?? SCALE_INTERVALS.chromatic!
    return new Set(intervals.map((iv) => (scaleRoot + iv) % 12))
  }, [scaleRoot, scaleKind])

  const rows = useMemo(
    () =>
      track.drumMode
        ? DRUM_ROWS
        : PIANO_PITCHES.map((p) => ({
            pitch: p,
            label: `${NOTE_NAMES[p % 12]}${Math.floor(p / 12) - 1}`,
          })),
    [track.drumMode],
  )

  const toggleCell = (pitch: number, stepIdx: number) => {
    const startBeat = stepIdx * stepBeats
    const existing = track.midiNotes.find(
      (n) => n.pitch === pitch && Math.abs(n.startBeat - startBeat) < stepBeats * 0.45,
    )
    if (existing) {
      deleteMidiNote(track.id, existing.id)
    } else {
      addMidiNote(track.id, {
        startBeat,
        durationBeats: stepBeats,
        pitch,
        velocity,
        channel: track.drumMode ? 9 : 0,
      })
    }
  }

  return (
    <section className={styles.panel} aria-label={`MIDI Editor for ${track.name}`}>
      <div className={styles.toolbar}>
        <span className={styles.title}>
          {track.drumMode ? 'DRUM LANE' : 'PIANO ROLL'} — {track.name}
        </span>

        <HardwareButton
          size="small"
          label={track.drumMode ? 'Piano Roll' : 'Drum Lane'}
          onClick={() => updateTrack(track.id, { drumMode: !track.drumMode })}
        />

        <div className={styles.field}>
          <span>Target</span>
          <SelectField
            aria-label="MIDI output target"
            value={track.midiTarget}
            onChange={(e) =>
              updateTrack(track.id, { midiTarget: e.target.value as StudioMidiTarget })
            }
          >
            <option value="soundfont">SoundFont2 (GM)</option>
            <option value="synth">Core SynthBlock</option>
            <option value="external">External MIDI Out</option>
          </SelectField>
        </div>

        {!track.drumMode && (
          <>
            <div className={styles.field}>
              <span>Key</span>
              <SelectField
                aria-label="Scale guide root"
                value={String(scaleRoot)}
                onChange={(e) => setScaleRoot(Number(e.target.value))}
              >
                {NOTE_NAMES.map((name, i) => (
                  <option key={name} value={String(i)}>
                    {name}
                  </option>
                ))}
              </SelectField>
            </div>
            <div className={styles.field}>
              <span>Scale</span>
              <SelectField
                aria-label="Scale guide mode"
                value={scaleKind}
                onChange={(e) => setScaleKind(e.target.value as keyof typeof SCALE_INTERVALS)}
              >
                <option value="chromatic">Chromatic</option>
                <option value="major">Major</option>
                <option value="minor">Natural Minor</option>
                <option value="pentatonicMinor">Minor Pentatonic</option>
              </SelectField>
            </div>
          </>
        )}

        <div className={styles.field}>
          <span>Grid</span>
          <SelectField
            aria-label="MIDI grid step"
            value={String(stepBeats)}
            onChange={(e) => setStepBeats(Number(e.target.value))}
          >
            <option value="1">1/4</option>
            <option value="0.5">1/8</option>
            <option value="0.25">1/16</option>
          </SelectField>
        </div>

        <label className={styles.field}>
          <span>Vel</span>
          <input
            type="range"
            min={20}
            max={127}
            value={velocity}
            onChange={(e) => setVelocity(Number(e.target.value))}
          />
          <span>{velocity}</span>
        </label>

        <HardwareButton
          size="small"
          label="Quantize"
          title="Quantize notes to active grid"
          onClick={() => quantizeTrackMidi(track.id, stepBeats, 1, 0)}
        />
      </div>

      <div className={styles.gridWrap}>
        <div className={styles.grid}>
          {rows.map((row) => {
            const inScale = track.drumMode || scaleSet.has(row.pitch % 12)
            return (
              <div key={row.pitch} className={`${styles.row} ${inScale ? '' : styles.outOfScale}`}>
                <div className={styles.keyLabel}>{row.label}</div>
                <div className={styles.cells}>
                  {Array.from({ length: TOTAL_STEPS }, (_, stepIdx) => {
                    const startBeat = stepIdx * stepBeats
                    const hit = track.midiNotes.find(
                      (n) =>
                        n.pitch === row.pitch &&
                        startBeat >= n.startBeat - 0.01 &&
                        startBeat < n.startBeat + n.durationBeats - 0.01,
                    )
                    const barStart = (stepIdx * stepBeats) % 4 === 0
                    return (
                      <button
                        key={stepIdx}
                        type="button"
                        className={`${styles.cell} ${barStart ? styles.barLine : ''} ${hit ? styles.noteOn : ''}`}
                        aria-label={`${row.label} beat ${startBeat}`}
                        onClick={() => toggleCell(row.pitch, stepIdx)}
                      />
                    )
                  })}
                </div>
              </div>
            )
          })}
        </div>
      </div>
    </section>
  )
}
