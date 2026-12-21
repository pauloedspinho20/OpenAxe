import { useEffect, useState } from 'react'
import { HardwareButton, InputField, SelectField } from '@openaxe/ui'
import { useStudioStore } from './studioStore'
import { useTempoStore } from '../state/tempoStore'
import { useIOStore } from '../state/ioStore'
import { useGraphStore } from '../state/graphStore'
import { useRegisterViewHistory } from '../hooks/useRegisterViewHistory'
import { PianoRollPanel } from './PianoRollPanel'
import { StudioExportDialog } from './StudioExportDialog'
import type { StudioSnapDivision } from './types'
import styles from './StudioView.module.css'

export interface StudioViewProps {
  onEditTrackInRig: (trackId: string) => void
}

const TOTAL_BEATS = 64 // 16 bars of 4/4 default canvas

function formatBarBeat(beats: number, beatsPerBar: number): string {
  const bpb = Math.max(1, beatsPerBar)
  const bar = Math.floor(beats / bpb) + 1
  const beat = Math.floor(beats % bpb) + 1
  const sub = Math.floor((beats % 1) * 4) + 1
  return `${String(bar).padStart(2, '0')}:${beat}:${sub}`
}

export function StudioView({ onEditTrackInRig }: StudioViewProps) {
  const projectName = useStudioStore((s) => s.projectName)
  const setProjectName = useStudioStore((s) => s.setProjectName)
  const tracks = useStudioStore((s) => s.tracks)
  const selectedTrackId = useStudioStore((s) => s.selectedTrackId)
  const selectedClipId = useStudioStore((s) => s.selectedClipId)
  const playing = useStudioStore((s) => s.playing)
  const recording = useStudioStore((s) => s.recording)
  const positionBeats = useStudioStore((s) => s.positionBeats)
  const loopEnabled = useStudioStore((s) => s.loopEnabled)
  const loopStartBeat = useStudioStore((s) => s.loopStartBeat)
  const loopEndBeat = useStudioStore((s) => s.loopEndBeat)
  const recordMode = useStudioStore((s) => s.recordMode)
  const snapDivision = useStudioStore((s) => s.snapDivision)
  const pixelsPerBeat = useStudioStore((s) => s.pixelsPerBeat)
  const canUndo = useStudioStore((s) => s.past.length > 0)
  const canRedo = useStudioStore((s) => s.future.length > 0)
  const undoStudio = useStudioStore((s) => s.undo)
  const redoStudio = useStudioStore((s) => s.redo)

  const setPlaying = useStudioStore((s) => s.setPlaying)
  const setRecording = useStudioStore((s) => s.setRecording)
  const setPositionBeats = useStudioStore((s) => s.setPositionBeats)
  const stop = useStudioStore((s) => s.stop)
  const setLoop = useStudioStore((s) => s.setLoop)
  const setRecordMode = useStudioStore((s) => s.setRecordMode)
  const setSnapDivision = useStudioStore((s) => s.setSnapDivision)
  const setPixelsPerBeat = useStudioStore((s) => s.setPixelsPerBeat)
  const selectTrack = useStudioStore((s) => s.selectTrack)
  const selectClip = useStudioStore((s) => s.selectClip)
  const addTrack = useStudioStore((s) => s.addTrack)
  const removeTrack = useStudioStore((s) => s.removeTrack)
  const updateTrack = useStudioStore((s) => s.updateTrack)
  const toggleFreezeTrack = useStudioStore((s) => s.toggleFreezeTrack)
  const setTrackRigSnapshot = useStudioStore((s) => s.setTrackRigSnapshot)
  const splitClipAtBeat = useStudioStore((s) => s.splitClipAtBeat)
  const duplicateClip = useStudioStore((s) => s.duplicateClip)
  const updateClip = useStudioStore((s) => s.updateClip)
  const deleteClip = useStudioStore((s) => s.deleteClip)
  const moveClip = useStudioStore((s) => s.moveClip)
  const trimClip = useStudioStore((s) => s.trimClip)
  const selectClipTake = useStudioStore((s) => s.selectClipTake)
  const resetProject = useStudioStore((s) => s.resetProject)

  const bpm = useTempoStore((s) => s.bpm)
  const beatsPerBar = useTempoStore((s) => s.timeSignatureNumerator)
  const railInputs = useIOStore((s) => s.railInputs)
  const [exportOpen, setExportOpen] = useState(false)

  // Register STUDIO undo/redo with the global view history bar (Ctrl/Cmd+Z).
  useRegisterViewHistory('studio', {
    undo: undoStudio,
    redo: redoStudio,
    canUndo,
    canRedo,
  })

  // Advance playhead smoothly when playing.
  useEffect(() => {
    if (!playing) return
    let raf = 0
    let last = performance.now()
    const tick = (now: number) => {
      const dtSec = (now - last) / 1000
      last = now
      const st = useStudioStore.getState()
      const deltaBeats = dtSec * (useTempoStore.getState().bpm / 60)
      let next = st.positionBeats + deltaBeats
      if (st.loopEnabled && st.loopEndBeat > st.loopStartBeat && next >= st.loopEndBeat) {
        next = st.loopStartBeat + ((next - st.loopEndBeat) % (st.loopEndBeat - st.loopStartBeat))
      }
      st.setPositionBeats(next)
      raf = window.requestAnimationFrame(tick)
    }
    raf = window.requestAnimationFrame(tick)
    return () => window.cancelAnimationFrame(raf)
  }, [playing])

  const handleToggleRecord = () => {
    if (recording) {
      setRecording(false)
      setPlaying(false)
    } else {
      setRecording(true)
    }
  }

  const handleEditInRig = (trackId: string) => {
    const track = tracks.find((t) => t.id === trackId)
    if (!track) return
    if (!track.rigSnapshotJson) {
      const g = useGraphStore.getState()
      setTrackRigSnapshot(
        trackId,
        JSON.stringify({ blocks: g.blocks, edges: g.edges, masterLevel: g.masterLevel }),
      )
    }
    useStudioStore.getState().setEditingRigTrackId(trackId)
    onEditTrackInRig(trackId)
  }

  const selectedTrack = tracks.find((t) => t.id === selectedTrackId) ?? tracks[0] ?? null
  const selectedClip = selectedTrack?.clips.find((c) => c.id === selectedClipId) ?? null

  const timelineWidth = TOTAL_BEATS * pixelsPerBeat

  return (
    <div className={styles.root} data-tour="studio-view">
      {/* Transport & Project Toolbar */}
      <div className={styles.toolbar}>
        <InputField
          type="text"
          className={styles.projectInput}
          aria-label="Project name"
          value={projectName}
          onChange={(e) => setProjectName(e.target.value)}
        />

        <div className={styles.transportGroup}>
          <HardwareButton
            size="small"
            label={playing ? 'Pause' : 'Play'}
            active={playing}
            tone="on"
            onClick={() => setPlaying(!playing)}
          />
          <HardwareButton size="small" label="Stop" onClick={stop} />
          <HardwareButton
            size="small"
            label={recording ? 'Stop Rec' : 'Rec'}
            variant="danger"
            active={recording}
            tone="on"
            onClick={handleToggleRecord}
          />
          <HardwareButton
            size="small"
            label="Loop"
            active={loopEnabled}
            tone="on"
            onClick={() => setLoop(loopStartBeat, loopEndBeat, !loopEnabled)}
          />
          <span className={styles.clock} aria-label="Transport position">
            {formatBarBeat(positionBeats, beatsPerBar)} · {bpm} BPM
          </span>
        </div>

        <div className={styles.controlsGroup}>
          <label className={styles.inlineField}>
            <span>Rec</span>
            <SelectField
              aria-label="Record mode"
              value={recordMode}
              onChange={(e) => setRecordMode(e.target.value as 'di' | 'wet')}
            >
              <option value="di">Dry DI + Live Rig</option>
              <option value="wet">Print Wet</option>
            </SelectField>
          </label>

          <label className={styles.inlineField}>
            <span>Snap</span>
            <SelectField
              aria-label="Grid snap"
              value={snapDivision}
              onChange={(e) => setSnapDivision(e.target.value as StudioSnapDivision)}
            >
              <option value="1/1">1 Bar</option>
              <option value="1/2">1/2</option>
              <option value="1/4">1/4</option>
              <option value="1/8">1/8</option>
              <option value="1/16">1/16</option>
              <option value="off">Off</option>
            </SelectField>
          </label>

          <label className={styles.inlineField}>
            <span>Zoom</span>
            <input
              type="range"
              min={20}
              max={120}
              value={pixelsPerBeat}
              onChange={(e) => setPixelsPerBeat(Number(e.target.value))}
            />
          </label>
        </div>

        <div className={styles.actionsGroup}>
          <HardwareButton size="small" label="+ Rig" onClick={() => addTrack('rig')} />
          <HardwareButton size="small" label="+ Audio" onClick={() => addTrack('audio')} />
          <HardwareButton size="small" label="+ MIDI" onClick={() => addTrack('midi')} />
          <HardwareButton size="small" label="Export" onClick={() => setExportOpen(true)} />
          <HardwareButton
            size="small"
            label="Clear"
            title="Start a fresh scratchpad"
            onClick={() => {
              if (window.confirm('Reset Studio scratchpad to a single empty Rig track?')) {
                resetProject()
              }
            }}
          />
        </div>
      </div>

      {/* Selected Clip Editing Strip */}
      {selectedTrack && selectedClip && (
        <div className={styles.clipBar}>
          <span className={styles.clipBarTitle}>Clip: {selectedClip.name}</span>
          <HardwareButton
            size="small"
            label="Split at Playhead"
            onClick={() => splitClipAtBeat(selectedTrack.id, selectedClip.id, positionBeats)}
          />
          <HardwareButton
            size="small"
            label="Duplicate"
            onClick={() => duplicateClip(selectedTrack.id, selectedClip.id)}
          />
          <HardwareButton
            size="small"
            label="← Nudge"
            onClick={() =>
              moveClip(selectedTrack.id, selectedClip.id, Math.max(0, selectedClip.startBeat - 1))
            }
          />
          <HardwareButton
            size="small"
            label="Nudge →"
            onClick={() => moveClip(selectedTrack.id, selectedClip.id, selectedClip.startBeat + 1)}
          />
          <HardwareButton
            size="small"
            label="Trim −"
            onClick={() =>
              trimClip(
                selectedTrack.id,
                selectedClip.id,
                Math.max(0.5, selectedClip.lengthBeats - 1),
              )
            }
          />
          <HardwareButton
            size="small"
            label="Trim +"
            onClick={() =>
              trimClip(selectedTrack.id, selectedClip.id, selectedClip.lengthBeats + 1)
            }
          />
          <label className={styles.inlineField}>
            <span>Gain</span>
            <input
              type="range"
              min={0}
              max={2}
              step={0.05}
              value={selectedClip.gain}
              onChange={(e) =>
                updateClip(selectedTrack.id, selectedClip.id, { gain: Number(e.target.value) })
              }
            />
          </label>
          {selectedClip.takes && selectedClip.takes.length > 1 && (
            <label className={styles.inlineField}>
              <span>Take</span>
              <SelectField
                aria-label="Active clip take"
                value={selectedClip.activeTakeId ?? selectedClip.takes[0]!.id}
                onChange={(e) => selectClipTake(selectedTrack.id, selectedClip.id, e.target.value)}
              >
                {selectedClip.takes.map((tk) => (
                  <option key={tk.id} value={tk.id}>
                    {tk.name}
                  </option>
                ))}
              </SelectField>
            </label>
          )}
          <HardwareButton
            size="small"
            label={selectedClip.muted ? 'Unmute' : 'Mute'}
            active={selectedClip.muted}
            tone="on"
            onClick={() =>
              updateClip(selectedTrack.id, selectedClip.id, { muted: !selectedClip.muted })
            }
          />
          <HardwareButton
            size="small"
            variant="danger"
            label="Delete"
            onClick={() => deleteClip(selectedTrack.id, selectedClip.id)}
          />
        </div>
      )}

      {/* Main Arrangement Workspace */}
      <div className={styles.arrangement}>
        <div className={styles.trackHeaders}>
          <div className={styles.rulerCorner}>TRACKS ({tracks.length})</div>
          {tracks.map((track) => {
            const selected = track.id === selectedTrack?.id
            return (
              <div
                key={track.id}
                className={`${styles.trackHeader} ${selected ? styles.trackHeaderSelected : ''}`}
                style={{ borderLeftColor: track.color }}
                onClick={() => selectTrack(track.id)}
              >
                <div className={styles.trackTop}>
                  <span className={styles.trackKind}>{track.kind.toUpperCase()}</span>
                  <InputField
                    type="text"
                    className={styles.trackNameInput}
                    aria-label="Track name"
                    value={track.name}
                    onClick={(e) => e.stopPropagation()}
                    onChange={(e) => updateTrack(track.id, { name: e.target.value })}
                  />
                  {tracks.length > 1 && (
                    <HardwareButton
                      size="small"
                      label="×"
                      aria-label={`Delete ${track.name}`}
                      onClick={(e) => {
                        e.stopPropagation()
                        removeTrack(track.id)
                      }}
                    />
                  )}
                </div>

                <div className={styles.trackControls}>
                  <HardwareButton
                    size="small"
                    label="M"
                    variant="danger"
                    active={track.mute}
                    tone="on"
                    onClick={(e) => {
                      e.stopPropagation()
                      updateTrack(track.id, { mute: !track.mute })
                    }}
                  />
                  <HardwareButton
                    size="small"
                    label="S"
                    variant="success"
                    active={track.solo}
                    tone="on"
                    onClick={(e) => {
                      e.stopPropagation()
                      updateTrack(track.id, { solo: !track.solo })
                    }}
                  />
                  <HardwareButton
                    size="small"
                    label="R"
                    variant="danger"
                    active={track.armed}
                    tone="on"
                    title="Arm track for recording"
                    onClick={(e) => {
                      e.stopPropagation()
                      updateTrack(track.id, { armed: !track.armed })
                    }}
                  />
                  {track.kind === 'rig' && (
                    <>
                      <HardwareButton
                        size="small"
                        label="Edit Rig"
                        title="Open this track's rig in RIG view"
                        onClick={(e) => {
                          e.stopPropagation()
                          handleEditInRig(track.id)
                        }}
                      />
                      <HardwareButton
                        size="small"
                        label={track.frozen ? 'Unfreeze' : 'Freeze'}
                        active={track.frozen}
                        tone="on"
                        title="Bounce NAM rig to cached audio stem to free CPU"
                        onClick={(e) => {
                          e.stopPropagation()
                          toggleFreezeTrack(track.id)
                        }}
                      />
                    </>
                  )}
                </div>

                <div className={styles.trackSliders}>
                  <input
                    type="range"
                    aria-label={`${track.name} volume`}
                    min={0}
                    max={1.5}
                    step={0.01}
                    value={track.volume}
                    onClick={(e) => e.stopPropagation()}
                    onChange={(e) => updateTrack(track.id, { volume: Number(e.target.value) })}
                  />
                  {railInputs.length > 1 && track.kind !== 'midi' && (
                    <SelectField
                      className={styles.portMini}
                      aria-label={`${track.name} input port`}
                      value={String(track.inputPort)}
                      onClick={(e) => e.stopPropagation()}
                      onChange={(e) => updateTrack(track.id, { inputPort: Number(e.target.value) })}
                    >
                      {railInputs.map((inp) => (
                        <option key={inp.port} value={String(inp.port)}>
                          IN {inp.port + 1}
                        </option>
                      ))}
                    </SelectField>
                  )}
                </div>
              </div>
            )
          })}
        </div>

        <div className={styles.timelineScroll}>
          <div className={styles.timelineCanvas} style={{ width: timelineWidth }}>
            {/* Ruler */}
            <div
              className={styles.ruler}
              onClick={(e) => {
                const rect = e.currentTarget.getBoundingClientRect()
                const beat = Math.max(0, (e.clientX - rect.left) / pixelsPerBeat)
                setPositionBeats(beat)
              }}
            >
              {loopEnabled && (
                <div
                  className={styles.loopBand}
                  style={{
                    left: loopStartBeat * pixelsPerBeat,
                    width: (loopEndBeat - loopStartBeat) * pixelsPerBeat,
                  }}
                />
              )}
              {Array.from({ length: Math.ceil(TOTAL_BEATS / beatsPerBar) }, (_, bar) => (
                <div
                  key={bar}
                  className={styles.barMarker}
                  style={{ left: bar * beatsPerBar * pixelsPerBeat }}
                >
                  {bar + 1}
                </div>
              ))}
            </div>

            {/* Playhead */}
            <div
              className={styles.playhead}
              style={{ left: positionBeats * pixelsPerBeat }}
              aria-hidden="true"
            />

            {/* Track Lanes */}
            {tracks.map((track) => (
              <div
                key={track.id}
                className={styles.lane}
                style={{ backgroundSize: `${pixelsPerBeat * beatsPerBar}px 100%` }}
                onClick={() => selectTrack(track.id)}
              >
                {track.clips.map((clip) => {
                  const isSelected = clip.id === selectedClipId
                  return (
                    <div
                      key={clip.id}
                      className={`${styles.clip} ${isSelected ? styles.clipSelected : ''} ${clip.muted ? styles.clipMuted : ''}`}
                      style={{
                        left: clip.startBeat * pixelsPerBeat,
                        width: Math.max(24, clip.lengthBeats * pixelsPerBeat),
                        borderColor: track.color,
                      }}
                      onClick={(e) => {
                        e.stopPropagation()
                        selectTrack(track.id)
                        selectClip(clip.id)
                      }}
                    >
                      <span className={styles.clipLabel}>
                        {clip.name}
                        {track.frozen ? ' [FROZEN]' : ''}
                      </span>
                      <div className={styles.waveform}>
                        {clip.peaks.map((pk, idx) => (
                          <span
                            key={idx}
                            className={styles.waveBar}
                            style={{
                              height: `${Math.max(12, pk * 100)}%`,
                              background: track.color,
                            }}
                          />
                        ))}
                      </div>
                    </div>
                  )
                })}

                {track.kind === 'midi' && track.midiNotes.length > 0 && (
                  <div
                    className={styles.midiSummaryClip}
                    style={{
                      left: 0,
                      width: Math.max(
                        pixelsPerBeat * 4,
                        Math.max(...track.midiNotes.map((n) => n.startBeat + n.durationBeats)) *
                          pixelsPerBeat,
                      ),
                      borderColor: track.color,
                    }}
                  >
                    <span className={styles.clipLabel}>
                      MIDI ({track.midiNotes.length} notes · {track.midiTarget})
                    </span>
                  </div>
                )}
              </div>
            ))}
          </div>
        </div>
      </div>

      {/* Piano Roll / Drum Lane Drawer for selected MIDI track */}
      {selectedTrack?.kind === 'midi' && <PianoRollPanel track={selectedTrack} />}

      <StudioExportDialog open={exportOpen} onClose={() => setExportOpen(false)} />
    </div>
  )
}
