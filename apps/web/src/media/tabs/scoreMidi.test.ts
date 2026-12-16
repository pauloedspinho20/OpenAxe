// @vitest-environment node
import { importer, Settings } from '@coderline/alphatab'
import { describe, expect, it } from 'vitest'

import { extractCoreSynthSong } from './scoreMidi'

function parseAlphaTex(tex: string) {
  const settings = new Settings()
  const imp = new importer.AlphaTexImporter()
  imp.initFromString(tex, settings)
  return { score: imp.readScore(), settings }
}

describe('extractCoreSynthSong', () => {
  it('extracts sorted events (stride 5), percussion flags, tempo changes, and metronome clicks', () => {
    const tex = [
      '\\tempo 120',
      '\\track "Lead"',
      '\\instrument 29',
      '0.6.4 2.6.4 4.6.4 5.6.4 | \\tempo 60 7.6.4 7.6.4 7.6.4 7.6.4',
      '\\track "Drums"',
      '\\staff {score}',
      '\\instrument percussion',
      'r.4 r.4 r.4 r.4 | r.4 r.4 r.4 r.4',
    ].join('\n')

    const { score, settings } = parseAlphaTex(tex)
    const song = extractCoreSynthSong(score, settings)

    expect(song.trackCount).toBe(2)
    expect(Array.from(song.trackIsPercussion)).toEqual([0, 1])
    // Bar 1 @ 120 BPM = 2s, Bar 2 @ 60 BPM = 4s -> total ~6s.
    expect(song.durationSeconds).toBeGreaterThan(5.5)
    expect(song.durationSeconds).toBeLessThan(6.5)

    expect(song.eventTimes.length).toBeGreaterThan(0)
    expect(song.eventData.length).toBe(song.eventTimes.length * 5)
    for (let i = 1; i < song.eventTimes.length; i++) {
      expect(song.eventTimes[i]!).toBeGreaterThanOrEqual(song.eventTimes[i - 1]!)
    }

    // Two bars of 4/4 -> 8 metronome clicks, downbeats accented (1, 0, 0, 0, 1, 0, 0, 0).
    expect(song.clickTimes.length).toBe(8)
    expect(song.clickAccents[0]).toBe(1)
    expect(song.clickAccents[1]).toBe(0)
    expect(song.clickAccents[4]).toBe(1)
    // Clicks in bar 2 (60 BPM) should be 1s apart vs 0.5s in bar 1 (120 BPM).
    expect(song.clickTimes[1]! - song.clickTimes[0]!).toBeCloseTo(0.5, 2)
    expect(song.clickTimes[5]! - song.clickTimes[4]!).toBeCloseTo(1.0, 2)
  })
})
