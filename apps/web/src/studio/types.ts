/**
 * Data model for OpenAxe STUDIO (Epic #701 — Mini-DAW).
 * Standalone only (Web + Desktop), never instantiated in plugin shells.
 */

export type StudioTrackKind = 'rig' | 'audio' | 'midi'

export type StudioMidiTarget = 'soundfont' | 'synth' | 'external'

export type StudioRecordMode = 'di' | 'wet'

export type StudioSnapDivision = '1/1' | '1/2' | '1/4' | '1/8' | '1/16' | 'off'

export interface StudioClipTake {
  id: string
  name: string
  assetKey?: string
  peaks: number[]
}

export interface StudioAudioClip {
  id: string
  name: string
  assetKey?: string
  startBeat: number
  offsetBeat: number
  lengthBeats: number
  gain: number
  fadeInBeats: number
  fadeOutBeats: number
  muted: boolean
  /** Normalized waveform preview peaks (0..1) for fast timeline rendering. */
  peaks: number[]
  /** Stacked loop/punch takes; activeTakeId selects which take sounds. */
  takes?: StudioClipTake[]
  activeTakeId?: string
}

export interface StudioMidiNote {
  id: string
  startBeat: number
  durationBeats: number
  pitch: number
  velocity: number
  channel: number
}

export interface StudioMidiCcEvent {
  id: string
  beat: number
  cc: 1 | 11 | 64 | 'pitchbend'
  value: number
}

export interface StudioTrack {
  id: string
  name: string
  kind: StudioTrackKind
  color: string
  volume: number
  pan: number
  mute: boolean
  solo: boolean
  armed: boolean
  frozen: boolean
  frozenAssetKey?: string
  /** Serialized rig preset/state JSON for Rig tracks ("Edit in RIG" round-trip). */
  rigSnapshotJson?: string
  /** Logical rail input port (0..3) for recording. */
  inputPort: number
  /** Logical rail output port (0..3) for cue/stem routing. */
  outputPort: number
  clips: StudioAudioClip[]
  midiNotes: StudioMidiNote[]
  midiCc: StudioMidiCcEvent[]
  midiTarget: StudioMidiTarget
  drumMode: boolean
}

export interface StudioProjectBundle {
  format: 'openaxe-studio'
  version: 1
  exportedAt: string
  name: string
  bpm: number
  timeSignatureNumerator: number
  timeSignatureDenominator: number
  loopEnabled: boolean
  loopStartBeat: number
  loopEndBeat: number
  tracks: StudioTrack[]
}
