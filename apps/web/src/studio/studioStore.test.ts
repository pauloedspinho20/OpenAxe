import { beforeEach, describe, expect, it } from 'vitest'
import { snapBeat, useStudioStore } from './studioStore'
import { encodeStandardMidiFile } from './exportHelpers'

describe('studioStore & exportHelpers (Epic #701)', () => {
  beforeEach(() => {
    useStudioStore.getState().resetProject()
  })

  it('snaps beats, manages multi-rig tracks, freeze/unfreeze, clip split/duplicate, and undo/redo', () => {
    expect(snapBeat(1.38, '1/4')).toBe(1)
    expect(snapBeat(1.38, '1/8')).toBe(1.5)
    expect(snapBeat(1.38, '1/16')).toBe(1.5)

    const store = useStudioStore.getState()
    const rigTrackId = store.tracks[0]!.id
    const clipId = store.addAudioClip(rigTrackId, {
      name: 'Riff DI',
      startBeat: 0,
      offsetBeat: 0,
      lengthBeats: 8,
      gain: 1,
      fadeInBeats: 0,
      fadeOutBeats: 0,
      muted: false,
      peaks: [0.5, 0.8, 0.4, 0.9],
    })

    // Split at beat 4 -> 2 clips of length 4.
    store.splitClipAtBeat(rigTrackId, clipId, 4)
    expect(useStudioStore.getState().tracks[0]!.clips.length).toBe(2)

    // Undo restores single 8-beat clip; redo brings split back.
    store.undo()
    expect(useStudioStore.getState().tracks[0]!.clips.length).toBe(1)
    store.redo()
    expect(useStudioStore.getState().tracks[0]!.clips.length).toBe(2)

    // Freeze / unfreeze toggle.
    store.toggleFreezeTrack(rigTrackId)
    expect(useStudioStore.getState().tracks[0]!.frozen).toBe(true)
    store.toggleFreezeTrack(rigTrackId)
    expect(useStudioStore.getState().tracks[0]!.frozen).toBe(false)
  })

  it('edits & quantizes MIDI notes, encodes .mid, and round-trips .openaxe-studio bundles', () => {
    const store = useStudioStore.getState()
    const midiId = store.addTrack('midi', 'Lead Synth')
    store.addMidiNote(midiId, {
      startBeat: 0.22,
      durationBeats: 0.5,
      pitch: 64,
      velocity: 100,
      channel: 0,
    })
    store.quantizeTrackMidi(midiId, 0.5, 1, 0)
    const quantized = useStudioStore.getState().tracks.find((t) => t.id === midiId)!.midiNotes[0]!
    expect(quantized.startBeat).toBe(0)

    const mid = encodeStandardMidiFile(useStudioStore.getState().tracks, 120)
    expect(mid[0]).toBe(0x4d) // 'M'
    expect(mid[1]).toBe(0x54) // 'T'
    expect(mid[2]).toBe(0x68) // 'h'
    expect(mid[3]).toBe(0x64) // 'd'

    const bundle = store.exportBundle(128, 4, 4)
    expect(bundle.format).toBe('openaxe-studio')
    expect(bundle.tracks.length).toBe(2)

    store.resetProject()
    expect(useStudioStore.getState().tracks.length).toBe(1)
    store.importBundle(bundle)
    expect(useStudioStore.getState().tracks.length).toBe(2)
  })
})
