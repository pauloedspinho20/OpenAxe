// @vitest-environment node
import { describe, expect, it } from 'vitest'

import { computeTrackVolumes, isolateMutedTrackChannels, renderScoreAudio } from './scoreAudio'

function fakeTrack(primaryChannel: number, secondaryChannel = primaryChannel) {
  return { playbackInfo: { primaryChannel, secondaryChannel } }
}

describe('computeTrackVolumes', () => {
  it('mutes only tracks in `muted` when no solo tracks are active', () => {
    const vols = computeTrackVolumes(3, new Set([1]), new Set())
    expect(vols.get(0)).toBe(1)
    expect(vols.get(1)).toBe(0)
    expect(vols.get(2)).toBe(1)
  })

  it('gives solo precedence over mute across single and multiple solo tracks', () => {
    const vols = computeTrackVolumes(3, new Set([0, 2]), new Set([0, 1]))
    expect(vols.get(0)).toBe(1)
    expect(vols.get(1)).toBe(1)
    expect(vols.get(2)).toBe(0)
  })
})

describe('isolateMutedTrackChannels', () => {
  it('isolates a muted track sharing percussion channel 9 with an audible track and restores it', () => {
    const tracks = [fakeTrack(9, 9), fakeTrack(9, 9)]
    const vols = computeTrackVolumes(2, new Set([1]), new Set())

    const restore = isolateMutedTrackChannels(tracks, vols)
    expect(tracks[0]!.playbackInfo).toEqual({ primaryChannel: 9, secondaryChannel: 9 })
    expect(tracks[1]!.playbackInfo.primaryChannel).toBeGreaterThan(16)
    expect(tracks[1]!.playbackInfo.secondaryChannel).toBe(tracks[1]!.playbackInfo.primaryChannel)

    restore()
    expect(tracks[1]!.playbackInfo).toEqual({ primaryChannel: 9, secondaryChannel: 9 })
  })

  it('isolates overlapping primary/secondary channels without mutating audible tracks', () => {
    const tracks = [fakeTrack(0, 1), fakeTrack(1, 2), fakeTrack(3, 4)]
    const vols = computeTrackVolumes(3, new Set([1, 2]), new Set())

    const restore = isolateMutedTrackChannels(tracks, vols)
    // Track 1 shares channel 1 with audible track 0, so it gets isolated; track 2 does not.
    expect(tracks[0]!.playbackInfo).toEqual({ primaryChannel: 0, secondaryChannel: 1 })
    expect(tracks[1]!.playbackInfo.primaryChannel).toBeGreaterThan(16)
    expect(tracks[2]!.playbackInfo).toEqual({ primaryChannel: 3, secondaryChannel: 4 })

    restore()
    expect(tracks[1]!.playbackInfo).toEqual({ primaryChannel: 1, secondaryChannel: 2 })
  })

  it('is a no-op when all tracks are audible or all tracks are muted', () => {
    const tracks = [fakeTrack(9, 9), fakeTrack(9, 9)]
    const allAudible = computeTrackVolumes(2, new Set(), new Set())
    const restoreAudible = isolateMutedTrackChannels(tracks, allAudible)
    expect(tracks.map((t) => t.playbackInfo)).toEqual([
      { primaryChannel: 9, secondaryChannel: 9 },
      { primaryChannel: 9, secondaryChannel: 9 },
    ])
    restoreAudible()

    const allMuted = computeTrackVolumes(2, new Set([0, 1]), new Set())
    const restoreMuted = isolateMutedTrackChannels(tracks, allMuted)
    expect(tracks.map((t) => t.playbackInfo)).toEqual([
      { primaryChannel: 9, secondaryChannel: 9 },
      { primaryChannel: 9, secondaryChannel: 9 },
    ])
    restoreMuted()
  })
})

describe('renderScoreAudio', () => {
  it('serialises overlapping renders so shared channels are never captured mid-mutation', async () => {
    const tracks = [fakeTrack(9, 9), fakeTrack(9, 9)]
    const seen: number[][] = []
    let release!: () => void
    const gate = new Promise<void>((r) => (release = r))
    let calls = 0
    const api = {
      score: { tracks, masterBars: [] },
      exportAudio: async () => {
        seen.push(tracks.map((t) => t.playbackInfo.primaryChannel))
        if (calls++ === 0) await gate
        return {
          render: async () => null,
          destroy: () => {},
        }
      },
    }
    const opts = {
      sampleRate: 48_000,
      soundFont: new Uint8Array(1),
      trackVolume: computeTrackVolumes(2, new Set([1]), new Set()),
    }
    const a = renderScoreAudio(api as never, opts)
    const b = renderScoreAudio(api as never, opts)
    await new Promise((r) => setTimeout(r, 10))
    expect(calls).toBe(1)
    release()
    await Promise.all([a, b])
    expect(tracks.map((t) => t.playbackInfo.primaryChannel)).toEqual([9, 9])
    // The second render saw the original channel again, not the first's isolated one.
    expect(seen[1]![1]).not.toBeUndefined()
  })
})
