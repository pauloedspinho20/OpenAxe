/**
 * Extracts a flat, real-time-ready song timeline (events in seconds + metronome
 * clicks) from an alphaTab Score via MidiFileGenerator, for OpenAxeMidiSynth.
 */
import { midi, type model, type Settings } from '@coderline/alphatab'

const PPQ = 960
const EVENT_STRIDE = 5

const EVENT_NOTE_ON = 1
const EVENT_NOTE_OFF = 2
const EVENT_CONTROL_CHANGE = 3
const EVENT_PROGRAM_CHANGE = 4
const EVENT_PITCH_BEND = 5

export interface CoreSynthSong {
  durationSeconds: number
  trackCount: number
  trackIsPercussion: Int32Array
  eventTimes: Float64Array
  eventData: Int32Array
  clickTimes: Float64Array
  clickAccents: Int32Array
}

interface RawEvent {
  tick: number
  track: number
  channel: number
  type: number
  data1: number
  data2: number
}

interface TempoChange {
  tick: number
  bpm: number
}

function clampInt(v: number, lo: number, hi: number): number {
  const n = Math.round(v)
  return n < lo ? lo : n > hi ? hi : n
}

function buildTickToSeconds(tempos: TempoChange[], initialBpm: number): (tick: number) => number {
  const sorted = [...tempos].sort((a, b) => a.tick - b.tick)
  // Collapse multiple tempo changes at the exact same tick (last wins).
  const points: { tick: number; sec: number; bpm: number }[] = []
  let curTick = 0
  let curSec = 0
  let curBpm = initialBpm > 0 ? initialBpm : 120
  for (const t of sorted) {
    const tk = Math.max(0, t.tick)
    const bpm = t.bpm > 0 ? t.bpm : curBpm
    if (points.length && points[points.length - 1]!.tick === tk) {
      points[points.length - 1]!.bpm = bpm
      curBpm = bpm
      continue
    }
    curSec += ((tk - curTick) * 60) / (curBpm * PPQ)
    curTick = tk
    curBpm = bpm
    points.push({ tick: tk, sec: curSec, bpm })
  }
  if (!points.length || points[0]!.tick > 0) {
    points.unshift({ tick: 0, sec: 0, bpm: initialBpm > 0 ? initialBpm : 120 })
  }

  return (tick: number) => {
    const tk = Math.max(0, tick)
    let lo = 0
    let hi = points.length - 1
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1
      if (points[mid]!.tick <= tk) lo = mid
      else hi = mid - 1
    }
    const p = points[lo]!
    return p.sec + ((tk - p.tick) * 60) / (p.bpm * PPQ)
  }
}

export function extractCoreSynthSong(score: model.Score, settings: Settings): CoreSynthSong {
  const rawEvents: RawEvent[] = []
  const rawClicks: { tick: number; accent: number }[] = []
  const tempos: TempoChange[] = []
  let tickShift = 0
  let maxEndTick = 0

  const handler: midi.IMidiFileHandler = {
    addTickShift(shift: number) {
      tickShift = shift
    },
    addTimeSignature() {},
    addRest() {},
    addMetronome(tick: number, counter: number) {
      rawClicks.push({ tick: tick + tickShift, accent: counter === 0 ? 1 : 0 })
    },
    addNote(
      track: number,
      start: number,
      length: number,
      key: number,
      velocity: number,
      channel: number,
    ) {
      const s = start + tickShift
      const e = s + Math.max(1, length)
      const k = clampInt(key, 0, 127)
      const vel = clampInt(velocity, 0, 127)
      rawEvents.push({ tick: s, track, channel, type: EVENT_NOTE_ON, data1: k, data2: vel })
      rawEvents.push({ tick: e, track, channel, type: EVENT_NOTE_OFF, data1: k, data2: 0 })
      if (e > maxEndTick) maxEndTick = e
    },
    addControlChange(
      track: number,
      tick: number,
      channel: number,
      controller: midi.ControllerType,
      value: number,
    ) {
      rawEvents.push({
        tick: tick + tickShift,
        track,
        channel,
        type: EVENT_CONTROL_CHANGE,
        data1: clampInt(controller, 0, 127),
        data2: clampInt(value, 0, 127),
      })
    },
    addProgramChange(track: number, tick: number, channel: number, program: number) {
      rawEvents.push({
        tick: tick + tickShift,
        track,
        channel,
        type: EVENT_PROGRAM_CHANGE,
        data1: clampInt(program, 0, 127),
        data2: 0,
      })
    },
    addTempo(tick: number, tempo: number) {
      tempos.push({ tick: tick + tickShift, bpm: tempo })
    },
    addBend(track: number, tick: number, channel: number, value: number) {
      rawEvents.push({
        tick: tick + tickShift,
        track,
        channel,
        type: EVENT_PITCH_BEND,
        data1: clampInt(value, 0, 16383),
        data2: 0,
      })
    },
    addNoteBend(track: number, tick: number, channel: number, _key: number, value: number) {
      // Standard SF2 synthesizers apply pitch bend per-channel.
      rawEvents.push({
        tick: tick + tickShift,
        track,
        channel,
        type: EVENT_PITCH_BEND,
        data1: clampInt(value, 0, 16383),
        data2: 0,
      })
    },
    finishTrack(_track: number, tick: number) {
      const end = tick + tickShift
      if (end > maxEndTick) maxEndTick = end
    },
  }

  const generator = new midi.MidiFileGenerator(score, settings, handler)
  generator.applyTranspositionPitches = false
  generator.generate()

  const toSec = buildTickToSeconds(tempos, score.tempo || 120)
  const trackCount = Math.max(1, score.tracks.length)
  const trackIsPercussion = new Int32Array(trackCount)
  score.tracks.forEach((tr, i) => {
    trackIsPercussion[i] =
      tr.staves[0]?.isPercussion || tr.playbackInfo.primaryChannel === 9 ? 1 : 0
  })

  const rank = (type: number) => {
    if (type === EVENT_PROGRAM_CHANGE) return 0
    if (type === EVENT_CONTROL_CHANGE) return 1
    if (type === EVENT_PITCH_BEND) return 2
    if (type === EVENT_NOTE_OFF) return 3
    return 4
  }
  rawEvents.sort((a, b) => (a.tick !== b.tick ? a.tick - b.tick : rank(a.type) - rank(b.type)))
  rawClicks.sort((a, b) => a.tick - b.tick)

  const eventTimes = new Float64Array(rawEvents.length)
  const eventData = new Int32Array(rawEvents.length * EVENT_STRIDE)
  for (let i = 0; i < rawEvents.length; i++) {
    const ev = rawEvents[i]!
    eventTimes[i] = toSec(ev.tick)
    const off = i * EVENT_STRIDE
    eventData[off] = ev.track
    eventData[off + 1] = ev.channel
    eventData[off + 2] = ev.type
    eventData[off + 3] = ev.data1
    eventData[off + 4] = ev.data2
  }

  const clickTimes = new Float64Array(rawClicks.length)
  const clickAccents = new Int32Array(rawClicks.length)
  for (let i = 0; i < rawClicks.length; i++) {
    clickTimes[i] = toSec(rawClicks[i]!.tick)
    clickAccents[i] = rawClicks[i]!.accent
  }

  return {
    durationSeconds: Math.max(0.01, toSec(maxEndTick)),
    trackCount,
    trackIsPercussion,
    eventTimes,
    eventData,
    clickTimes,
    clickAccents,
  }
}
