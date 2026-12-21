/**
 * Deterministic WAV & Standard MIDI File (.mid) export helpers for STUDIO (Epic #701 M6).
 */
import type { StudioMidiNote, StudioTrack } from './types'

function writeVarLen(out: number[], value: number): void {
  let v = Math.max(0, Math.floor(value))
  const bytes = [v & 0x7f]
  v >>= 7
  while (v > 0) {
    bytes.push((v & 0x7f) | 0x80)
    v >>= 7
  }
  for (let i = bytes.length - 1; i >= 0; i--) out.push(bytes[i]!)
}

function pushU16BE(out: number[], v: number): void {
  out.push((v >> 8) & 0xff, v & 0xff)
}

function pushU32BE(out: number[], v: number): void {
  out.push((v >>> 24) & 0xff, (v >>> 16) & 0xff, (v >>> 8) & 0xff, v & 0xff)
}

/** Encode MIDI tracks into a Standard MIDI File (.mid, Format 1, 480 TPQN). */
export function encodeStandardMidiFile(tracks: readonly StudioTrack[], bpm: number): Uint8Array {
  const tpqn = 480
  const midiTracks = tracks.filter((t) => t.kind === 'midi' && t.midiNotes.length > 0)
  const out: number[] = []

  // Header chunk MThd
  out.push(0x4d, 0x54, 0x68, 0x64)
  pushU32BE(out, 6)
  pushU16BE(out, 1) // Format 1
  pushU16BE(out, midiTracks.length + 1) // Tempo track + N MIDI tracks
  pushU16BE(out, tpqn)

  // Track 0: Tempo meta event
  const tempoData: number[] = []
  const usPerBeat = Math.max(100000, Math.round(60_000_000 / Math.max(30, bpm)))
  writeVarLen(tempoData, 0)
  tempoData.push(
    0xff,
    0x51,
    0x03,
    (usPerBeat >> 16) & 0xff,
    (usPerBeat >> 8) & 0xff,
    usPerBeat & 0xff,
  )
  writeVarLen(tempoData, 0)
  tempoData.push(0xff, 0x2f, 0x00) // End of track
  out.push(0x4d, 0x54, 0x72, 0x6b)
  pushU32BE(out, tempoData.length)
  out.push(...tempoData)

  // MIDI tracks
  for (const track of midiTracks) {
    const events: { tick: number; bytes: number[] }[] = []
    for (const note of track.midiNotes as StudioMidiNote[]) {
      const ch = note.channel & 0x0f
      const startTick = Math.max(0, Math.round(note.startBeat * tpqn))
      const endTick = Math.max(
        startTick + 1,
        Math.round((note.startBeat + note.durationBeats) * tpqn),
      )
      events.push({ tick: startTick, bytes: [0x90 | ch, note.pitch & 0x7f, note.velocity & 0x7f] })
      events.push({ tick: endTick, bytes: [0x80 | ch, note.pitch & 0x7f, 0] })
    }
    events.sort((a, b) => a.tick - b.tick)

    const trkData: number[] = []
    let prevTick = 0
    for (const ev of events) {
      writeVarLen(trkData, ev.tick - prevTick)
      prevTick = ev.tick
      trkData.push(...ev.bytes)
    }
    writeVarLen(trkData, 0)
    trkData.push(0xff, 0x2f, 0x00)
    out.push(0x4d, 0x54, 0x72, 0x6b)
    pushU32BE(out, trkData.length)
    out.push(...trkData)
  }

  return new Uint8Array(out)
}

/** Trigger a browser download for a Blob. */
export function downloadBlob(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = filename
  a.click()
  window.setTimeout(() => URL.revokeObjectURL(url), 1000)
}
