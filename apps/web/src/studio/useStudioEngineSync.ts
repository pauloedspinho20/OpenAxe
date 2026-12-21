import { useEffect, useRef } from 'react'
import { getShellKind } from '../native/openaxe'
import { useStudioStore } from './studioStore'
import { useTempoStore } from '../state/tempoStore'
import {
  computeWaveformPeaks,
  concatFloat32,
  getStudioClipPcm,
  putStudioClipPcm,
} from './studioClipBuffers'
import type { StudioMidiTarget, StudioTrackKind } from './types'

export interface StudioCoreTarget {
  studioCall?: (op: string, payload?: Record<string, unknown>) => Promise<Record<string, unknown>>
}

const KIND_TO_CORE: Record<StudioTrackKind, number> = {
  rig: 0,
  audio: 1,
  midi: 2,
}

const MIDI_TARGET_TO_CORE: Record<StudioMidiTarget, number> = {
  soundfont: 0,
  synth: 1,
  external: 2,
}

/**
 * Full real-time bridge between STUDIO UI state and packages/core OpenAxeSession:
 * - Syncs transport (play/pause/record/loop/BPM/time-sig)
 * - Syncs tracks, strip params, audio clips, MIDI notes, rig snapshots, and freeze state
 * - Drains real recorded PCM from core while recording and creates clips / stacked takes
 * - Drains external MIDI Out events and forwards them to Web MIDI output ports
 * Completely inactive in VST3/CLAP/AU plugin shells.
 */
export function useStudioEngineSync(rig: StudioCoreTarget | null): void {
  const isPluginShell = getShellKind() === 'plugin'
  const tracks = useStudioStore((s) => s.tracks)
  const playing = useStudioStore((s) => s.playing)
  const recording = useStudioStore((s) => s.recording)
  const loopEnabled = useStudioStore((s) => s.loopEnabled)
  const loopStartBeat = useStudioStore((s) => s.loopStartBeat)
  const loopEndBeat = useStudioStore((s) => s.loopEndBeat)
  const bpm = useTempoStore((s) => s.bpm)
  const numerator = useTempoStore((s) => s.timeSignatureNumerator)
  const denominator = useTempoStore((s) => s.timeSignatureDenominator)

  // Map UI track ID -> core OpenAxeSession integer trackId.
  const coreTrackIdsRef = useRef<Map<string, number>>(new Map())
  const uploadedClipsRef = useRef<Set<number>>(new Set())
  const frozenSetRef = useRef<Map<string, boolean>>(new Map())
  const recChunksLRef = useRef<Float32Array[]>([])
  const recChunksRRef = useRef<Float32Array[]>([])
  const recStartBeatRef = useRef<number>(0)
  const wasRecordingRef = useRef<boolean>(false)
  const midiOutputsRef = useRef<MIDIOutput[]>([])

  // 1. Sync BPM & Time Signature
  useEffect(() => {
    if (!rig?.studioCall || isPluginShell) return
    void rig.studioCall('setBpm', { bpm })
    void rig.studioCall('setTimeSignature', { numerator, denominator })
  }, [rig, isPluginShell, bpm, numerator, denominator])

  // 2. Sync Loop Region
  useEffect(() => {
    if (!rig?.studioCall || isPluginShell) return
    const framesPerBeat = (60 / Math.max(30, bpm)) * 48000
    void rig.studioCall('setLoop', {
      startFrame: Math.round(loopStartBeat * framesPerBeat),
      endFrame: Math.round(loopEndBeat * framesPerBeat),
      enabled: loopEnabled,
    })
  }, [rig, isPluginShell, bpm, loopEnabled, loopStartBeat, loopEndBeat])

  // 3. Sync Tracks, Strip Params, Audio Clips, MIDI Notes, Rig State & Freeze
  useEffect(() => {
    if (!rig?.studioCall || isPluginShell) return
    const framesPerBeat = (60 / Math.max(30, bpm)) * 48000

    let cancelled = false
    const sync = async () => {
      const map = coreTrackIdsRef.current
      const liveIds = new Set(tracks.map((t) => t.id))

      // Remove deleted tracks from core.
      for (const [uiId, coreId] of [...map.entries()]) {
        if (!liveIds.has(uiId)) {
          await rig.studioCall!('removeTrack', { trackId: coreId })
          map.delete(uiId)
          frozenSetRef.current.delete(uiId)
        }
      }

      for (const track of tracks) {
        if (cancelled) return
        let coreId = map.get(track.id)
        if (!coreId) {
          const res = await rig.studioCall!('addTrack', { kind: KIND_TO_CORE[track.kind] })
          if (typeof res.trackId === 'number' && res.trackId > 0) {
            coreId = res.trackId
            map.set(track.id, coreId)
          } else {
            continue
          }
        }

        await rig.studioCall!('setTrackParams', {
          trackId: coreId,
          volume: track.volume,
          pan: track.pan,
          mute: track.mute,
          solo: track.solo,
          armed: track.armed,
          midiTarget: MIDI_TARGET_TO_CORE[track.midiTarget],
        })

        // Upload any audio clip PCM buffers not yet sent to core, then push placements.
        if (track.kind !== 'midi') {
          const placements: Record<string, unknown>[] = []
          for (let i = 0; i < track.clips.length; i++) {
            const clip = track.clips[i]!
            const pcmKey = clip.assetKey ?? clip.id
            const pcm = getStudioClipPcm(pcmKey)
            if (!pcm) continue
            if (!uploadedClipsRef.current.has(pcm.coreClipId)) {
              await rig.studioCall!('putClip', {
                clipId: pcm.coreClipId,
                left: pcm.left,
                right: pcm.right,
                sampleRate: pcm.sampleRate,
              })
              uploadedClipsRef.current.add(pcm.coreClipId)
            }
            placements.push({
              placementId: i + 1,
              clipId: pcm.coreClipId,
              startFrame: Math.round(clip.startBeat * framesPerBeat),
              offsetFrame: Math.round(clip.offsetBeat * framesPerBeat),
              lengthFrames: Math.round(clip.lengthBeats * framesPerBeat),
              gain: clip.gain,
              fadeInFrames: Math.round(clip.fadeInBeats * framesPerBeat),
              fadeOutFrames: Math.round(clip.fadeOutBeats * framesPerBeat),
              muted: clip.muted,
            })
          }
          await rig.studioCall!('setTrackClips', { trackId: coreId, clips: placements })
        }

        // Sync MIDI notes.
        if (track.kind === 'midi') {
          const notes = track.midiNotes.map((n) => ({
            startFrame: Math.round(n.startBeat * framesPerBeat),
            durationFrames: Math.max(1, Math.round(n.durationBeats * framesPerBeat)),
            pitch: n.pitch,
            velocity: n.velocity,
            channel: n.channel,
          }))
          await rig.studioCall!('setTrackMidiNotes', { trackId: coreId, notes })
        }

        // Handle Track Freeze / Unfreeze transitions for Rig tracks.
        if (track.kind === 'rig') {
          const prevFrozen = frozenSetRef.current.get(track.id) ?? false
          if (track.frozen && !prevFrozen) {
            const maxBeat = Math.max(16, ...track.clips.map((c) => c.startBeat + c.lengthBeats))
            const frozenClipId = 9000 + coreId
            await rig.studioCall!('freezeTrack', {
              trackId: coreId,
              startFrame: 0,
              numFrames: Math.round(maxBeat * framesPerBeat),
              frozenClipId,
            })
            frozenSetRef.current.set(track.id, true)
          } else if (!track.frozen && prevFrozen) {
            await rig.studioCall!('setTrackFrozen', {
              trackId: coreId,
              frozen: false,
              frozenClipId: 0,
            })
            frozenSetRef.current.set(track.id, false)
          }
        }
      }
    }

    void sync()
    return () => {
      cancelled = true
    }
  }, [rig, isPluginShell, tracks, bpm])

  // 4. Sync Play / Pause / Record & Drain Real Recorded PCM
  useEffect(() => {
    if (!rig?.studioCall || isPluginShell) return

    if (recording && !wasRecordingRef.current) {
      recChunksLRef.current = []
      recChunksRRef.current = []
      recStartBeatRef.current = useStudioStore.getState().positionBeats
    }

    void rig.studioCall('setRecording', { recording })
    if (playing) {
      void rig.studioCall('play')
    } else {
      void rig.studioCall('pause')
    }

    let drainInterval: number | null = null
    if (recording && playing) {
      drainInterval = window.setInterval(() => {
        void rig.studioCall!('drainRecorded', { maxFrames: 8192 }).then((res) => {
          const frames = typeof res.frames === 'number' ? res.frames : 0
          if (frames > 0 && res.left && res.right) {
            const l =
              res.left instanceof Float32Array ? res.left : new Float32Array(res.left as number[])
            const r =
              res.right instanceof Float32Array
                ? res.right
                : new Float32Array(res.right as number[])
            recChunksLRef.current.push(l)
            recChunksRRef.current.push(r)
          }
        })
      }, 80)
    } else if (!recording && wasRecordingRef.current) {
      // Final drain & attach recorded stereo PCM to the armed track (or stack a take).
      void rig.studioCall('drainRecorded', { maxFrames: 16384 }).then((res) => {
        const frames = typeof res.frames === 'number' ? res.frames : 0
        if (frames > 0 && res.left && res.right) {
          const l =
            res.left instanceof Float32Array ? res.left : new Float32Array(res.left as number[])
          const r =
            res.right instanceof Float32Array ? res.right : new Float32Array(res.right as number[])
          recChunksLRef.current.push(l)
          recChunksRRef.current.push(r)
        }
        const left = concatFloat32(recChunksLRef.current)
        const right = concatFloat32(recChunksRRef.current)
        recChunksLRef.current = []
        recChunksRRef.current = []
        if (left.length < 128) return

        const st = useStudioStore.getState()
        const armed = st.tracks.find((t) => t.armed && t.kind !== 'midi')
        if (!armed) return

        const assetKey = `studio-rec-${Date.now().toString(36)}`
        putStudioClipPcm(assetKey, left, right, 48000)
        const peaks = computeWaveformPeaks(left, 32)
        const curBpm = useTempoStore.getState().bpm
        const lenBeats = Math.max(0.5, (left.length / 48000) * (curBpm / 60))
        const startBeat = recStartBeatRef.current

        // If an existing clip overlaps the same start region, stack as a loop/punch Take!
        const overlapping = armed.clips.find((c) => Math.abs(c.startBeat - startBeat) < 1.0)
        if (overlapping) {
          const existingTakes = overlapping.takes ?? [
            {
              id: `take-1-${overlapping.id}`,
              name: 'Take 1',
              ...(overlapping.assetKey ? { assetKey: overlapping.assetKey } : {}),
              peaks: overlapping.peaks,
            },
          ]
          const newTakeId = `take-${existingTakes.length + 1}-${Date.now().toString(36)}`
          const newTake = {
            id: newTakeId,
            name: `Take ${existingTakes.length + 1}`,
            assetKey,
            peaks,
          }
          st.updateClip(armed.id, overlapping.id, {
            assetKey,
            peaks,
            lengthBeats: Math.max(overlapping.lengthBeats, lenBeats),
            takes: [...existingTakes, newTake],
            activeTakeId: newTakeId,
          })
        } else {
          st.addAudioClip(armed.id, {
            name: `${st.recordMode === 'di' ? 'DI' : 'Wet'} Take ${armed.clips.length + 1}`,
            assetKey,
            startBeat,
            offsetBeat: 0,
            lengthBeats: Math.round(lenBeats * 4) / 4,
            gain: 1,
            fadeInBeats: 0.0625,
            fadeOutBeats: 0.0625,
            muted: false,
            peaks,
          })
        }
      })
    }

    wasRecordingRef.current = recording
    return () => {
      if (drainInterval !== null) window.clearInterval(drainInterval)
    }
  }, [rig, isPluginShell, playing, recording])

  // 5. External MIDI Out polling while playing (Web MIDI Output)
  useEffect(() => {
    if (!rig?.studioCall || isPluginShell || !playing) return
    const hasExternalMidi = tracks.some(
      (t) => t.kind === 'midi' && t.midiTarget === 'external' && !t.mute,
    )
    if (!hasExternalMidi) return

    if (
      midiOutputsRef.current.length === 0 &&
      typeof navigator !== 'undefined' &&
      'requestMIDIAccess' in navigator
    ) {
      void navigator
        .requestMIDIAccess()
        .then((access) => {
          midiOutputsRef.current = [...access.outputs.values()]
        })
        .catch(() => {})
    }

    const id = window.setInterval(() => {
      void rig.studioCall!('drainMidiOut').then((res) => {
        const events = Array.isArray(res.events) ? (res.events as number[][]) : []
        if (events.length === 0 || midiOutputsRef.current.length === 0) return
        for (const ev of events) {
          for (const out of midiOutputsRef.current) {
            try {
              out.send(ev)
            } catch {
              // ignore disconnected port
            }
          }
        }
      })
    }, 20)

    return () => window.clearInterval(id)
  }, [rig, isPluginShell, playing, tracks])
}
