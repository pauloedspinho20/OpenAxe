/**
 * The backing-track transport (issue #205): one interface over the core's
 * backing-track player, whichever shell hosts it.
 *
 *   - web: ops travel to the rig AudioWorklet (`player` messages), which owns
 *     the core's OpenAxePlayer next to the rig graph;
 *   - desktop: ops go over the `openAxe.player` bridge to the player AudioIO
 *     renders after the graph in the miniaudio callback.
 *
 * Either way the track is rendered by packages/core and mixed after the rig
 * into the same output, so it reaches the device the rig plays through.
 * Decoding is done here, in the UI (decodeAudioData exists in every webview),
 * and the PCM streams to the core in chunks so no single message blocks the
 * audio thread.
 */
import type { PlayerStatus } from '../engine/RigWorkletNode'
import type { OpenAxeBridge, OpenAxePlayerReply } from '../native/openaxe'
import type { CoreSynthSong } from './tabs/scoreMidi'

export type { PlayerStatus }

export interface DecodedTrack {
  /** One Float32Array per channel (1 or 2). */
  channels: Float32Array[]
  sampleRate: number
  frames: number
}

export interface CoreSynthTransport {
  /** Uploads a SoundFont2 binary if its id is not already loaded on the core. */
  loadSoundFont(
    id: string,
    bytes: Uint8Array,
    onProgress?: (fraction: number) => void,
  ): Promise<PlayerStatus>
  unloadSoundFont(): Promise<void>
  loadSong(song: CoreSynthSong): Promise<PlayerStatus>
  unloadSong(): Promise<void>
  play(): Promise<PlayerStatus>
  pause(): Promise<PlayerStatus>
  seek(seconds: number): Promise<PlayerStatus>
  setSpeed(speed: number): Promise<PlayerStatus>
  setSemitones(semitones: number): Promise<PlayerStatus>
  setVolume(volume: number): Promise<PlayerStatus>
  setLoop(startSec: number, endSec: number, enabled: boolean): Promise<PlayerStatus>
  setCountIn(clicks: number, intervalSeconds: number, accentEvery: number): Promise<PlayerStatus>
  setMetronome(enabled: boolean, volume: number): Promise<PlayerStatus>
  setTrackMute(track: number, muted: boolean): Promise<PlayerStatus>
  setTrackSolo(track: number, solo: boolean): Promise<PlayerStatus>
  setTrackVolume(track: number, volume: number): Promise<PlayerStatus>
  setTrackPan(track: number, pan: number): Promise<PlayerStatus>
  setTrackProgram(track: number, program: number): Promise<PlayerStatus>
  setReverbMix(mix: number): Promise<PlayerStatus>
  setChorusMix(mix: number): Promise<PlayerStatus>
  status(): Promise<PlayerStatus>
}

/** Global Mixer channel a loaded track plays on. */
export type PlayerBus = 'player' | 'tabs'

export interface BackingTransport {
  /** Streams a decoded track into the core; resolves once it is playable. */
  load(
    track: DecodedTrack,
    onProgress?: (fraction: number) => void,
    bus?: PlayerBus,
  ): Promise<PlayerStatus>
  unload(): Promise<void>
  play(): Promise<PlayerStatus>
  pause(): Promise<PlayerStatus>
  seek(frame: number): Promise<PlayerStatus>
  setSpeed(speed: number): Promise<PlayerStatus>
  setSemitones(semitones: number): Promise<PlayerStatus>
  setVolume(volume: number): Promise<PlayerStatus>
  setLoop(start: number, end: number, enabled: boolean): Promise<PlayerStatus>
  /** Clicks before the next play; intervalSeconds is in output time (tempo and speed folded in). */
  setCountIn(clicks: number, intervalSeconds: number, accentEvery: number): Promise<PlayerStatus>
  status(): Promise<PlayerStatus>
  /** Real-time C++20 SoundFont2 synth attached alongside the backing player. */
  synth?: CoreSynthTransport
}

/** Frames per streamed chunk: ~1 s, small enough to never stall a render. */
export const LOAD_CHUNK_FRAMES = 48_000

/** Interleave `frames` frames from `offset` (all channels) into one buffer. */
export function interleave(channels: Float32Array[], offset: number, frames: number): Float32Array {
  const n = channels.length
  const out = new Float32Array(frames * n)
  for (let c = 0; c < n; c++) {
    const src = channels[c]!
    for (let i = 0; i < frames; i++) out[i * n + c] = src[offset + i] ?? 0
  }
  return out
}

/** Interleaved little-endian int16, base64-encoded (the desktop wire format). */
export function pcm16Base64(interleaved: Float32Array): string {
  const bytes = new Uint8Array(interleaved.length * 2)
  const view = new DataView(bytes.buffer)
  for (let i = 0; i < interleaved.length; i++) {
    const v = Math.max(-1, Math.min(1, interleaved[i]!))
    view.setInt16(i * 2, Math.round(v * 32767), true)
  }
  let binary = ''
  const STEP = 0x8000
  for (let i = 0; i < bytes.length; i += STEP) {
    binary += String.fromCharCode(...bytes.subarray(i, i + STEP))
  }
  return btoa(binary)
}

function uint8Base64(bytes: Uint8Array): string {
  let binary = ''
  const STEP = 0x8000
  for (let i = 0; i < bytes.length; i += STEP) {
    binary += String.fromCharCode(...bytes.subarray(i, i + STEP))
  }
  return btoa(binary)
}

const WORKLET_SF2_CHUNK_BYTES = 512 * 1024
const BRIDGE_SF2_CHUNK_BYTES = 256 * 1024

function makeSynthTransport(
  call: PlayerOp,
  chunkBytes: number,
  wireChunk: (chunk: Uint8Array) => Record<string, unknown>,
  jsonArrays: boolean,
  transfer: boolean,
): CoreSynthTransport {
  let loadedSf2Id: string | null = null
  return {
    async loadSoundFont(id, bytes, onProgress) {
      if (loadedSf2Id === id) {
        onProgress?.(1)
        return call('synthStatus')
      }
      loadedSf2Id = null
      await call('synthSf2LoadBegin', { totalBytes: bytes.byteLength })
      for (let offset = 0; offset < bytes.byteLength; offset += chunkBytes) {
        const end = Math.min(bytes.byteLength, offset + chunkBytes)
        // Always slice() so worklet transfer never detaches the caller's cached Uint8Array.
        const chunk = bytes.slice(offset, end)
        await call(
          'synthSf2LoadWrite',
          { offset, ...wireChunk(chunk) },
          transfer ? [chunk.buffer] : undefined,
        )
        onProgress?.(Math.min(1, end / bytes.byteLength))
      }
      const status = await call('synthSf2LoadEnd')
      loadedSf2Id = id
      return status
    },
    async unloadSoundFont() {
      loadedSf2Id = null
      await call('synthSf2Unload')
    },
    async loadSong(song) {
      if (jsonArrays) {
        return call('synthLoadSong', {
          durationSec: song.durationSeconds,
          trackIsPercussion: Array.from(song.trackIsPercussion),
          eventTimes: Array.from(song.eventTimes),
          eventData: Array.from(song.eventData),
          clickTimes: Array.from(song.clickTimes),
          clickAccents: Array.from(song.clickAccents),
        })
      }
      const trackIsPercussion = song.trackIsPercussion.slice()
      const eventTimes = song.eventTimes.slice()
      const eventData = song.eventData.slice()
      const clickTimes = song.clickTimes.slice()
      const clickAccents = song.clickAccents.slice()
      return call(
        'synthLoadSong',
        {
          durationSec: song.durationSeconds,
          trackIsPercussion,
          eventTimes,
          eventData,
          clickTimes,
          clickAccents,
        },
        transfer
          ? [
              trackIsPercussion.buffer,
              eventTimes.buffer,
              eventData.buffer,
              clickTimes.buffer,
              clickAccents.buffer,
            ]
          : undefined,
      )
    },
    async unloadSong() {
      await call('synthUnloadSong')
    },
    play: () => call('synthPlay'),
    pause: () => call('synthPause'),
    seek: (seconds) => call('synthSeek', { seconds: Math.max(0, seconds) }),
    setSpeed: (value) => call('synthSetSpeed', { value }),
    setSemitones: (value) => call('synthSetSemitones', { value: Math.round(value) }),
    setVolume: (value) => call('synthSetVolume', { value }),
    setLoop: (startSec, endSec, enabled) => call('synthSetLoop', { startSec, endSec, enabled }),
    setCountIn: (clicks, interval, accent) => call('synthSetCountIn', { clicks, interval, accent }),
    setMetronome: (enabled, volume) => call('synthSetMetronome', { enabled, volume }),
    setTrackMute: (track, muted) => call('synthSetTrackMute', { track, muted }),
    setTrackSolo: (track, solo) => call('synthSetTrackSolo', { track, solo }),
    setTrackVolume: (track, volume) => call('synthSetTrackVolume', { track, volume }),
    setTrackPan: (track, pan) => call('synthSetTrackPan', { track, pan }),
    setTrackProgram: (track, program) => call('synthSetTrackProgram', { track, program }),
    setReverbMix: (mix) => call('synthSetReverbMix', { mix }),
    setChorusMix: (mix) => call('synthSetChorusMix', { mix }),
    status: () => call('synthStatus'),
  }
}

type PlayerOp = (
  op: string,
  args?: Record<string, unknown>,
  transfer?: Transferable[],
) => Promise<PlayerStatus>

function makeTransport(
  call: PlayerOp,
  wireChunk: (chunk: Float32Array) => Record<string, unknown>,
  transfer: boolean,
): BackingTransport {
  return {
    async load(track, onProgress, bus = 'player') {
      const channels = track.channels.length
      await call('loadBegin', {
        frames: track.frames,
        channels,
        sampleRate: track.sampleRate,
        bus,
      })
      for (let offset = 0; offset < track.frames; offset += LOAD_CHUNK_FRAMES) {
        const n = Math.min(LOAD_CHUNK_FRAMES, track.frames - offset)
        const chunk = interleave(track.channels, offset, n)
        await call(
          'loadWrite',
          { offset, channels, ...wireChunk(chunk) },
          transfer ? [chunk.buffer] : undefined,
        )
        onProgress?.(Math.min(1, (offset + n) / track.frames))
      }
      return call('loadEnd')
    },
    async unload() {
      await call('unload')
    },
    play: () => call('play'),
    pause: () => call('pause'),
    seek: (frame) => call('seek', { frame: Math.max(0, Math.round(frame)) }),
    setSpeed: (value) => call('setSpeed', { value }),
    setSemitones: (value) => call('setSemitones', { value }),
    setVolume: (value) => call('setVolume', { value }),
    setLoop: (start, end, enabled) =>
      call('setLoop', { start: Math.round(start), end: Math.round(end), enabled }),
    setCountIn: (clicks, interval, accent) => call('setCountIn', { clicks, interval, accent }),
    status: () => call('status'),
  }
}

/** Web: the rig worklet's player channel (GraphRig.playerPort). */
export function createWorkletTransport(port: {
  player(
    op: string,
    args?: Record<string, unknown>,
    transfer?: Transferable[],
  ): Promise<PlayerStatus>
}): BackingTransport {
  const call: PlayerOp = (op, args, transfer) => port.player(op, args, transfer)
  return {
    ...makeTransport(call, (data) => ({ data }), true),
    synth: makeSynthTransport(call, WORKLET_SF2_CHUNK_BYTES, (data) => ({ data }), false, true),
  }
}

function toStatus(reply: OpenAxePlayerReply, op: string): PlayerStatus {
  if (!reply.ok) throw new Error(reply.error ?? `player ${op} failed`)
  return {
    position: reply.position ?? 0,
    length: reply.length ?? 0,
    sampleRate: reply.sampleRate ?? 0,
    playing: reply.playing ?? false,
    meter: reply.meter ?? 0,
    counting: reply.counting ?? false,
  }
}

/** Desktop: the `openAxe.player` bridge handler. */
export function createBridgeTransport(bridge: Pick<OpenAxeBridge, 'player'>): BackingTransport {
  const call: PlayerOp = async (op, args) => {
    const reply = await bridge.player({ op, ...(args ?? {}) })
    // Chunk write replies do not carry a full status payload; normalize so every op resolves alike.
    if (op === 'loadWrite' || op === 'synthSf2LoadWrite') {
      if (!reply.ok) throw new Error(reply.error ?? `${op} failed`)
      return { position: 0, length: 0, sampleRate: 0, playing: false, meter: 0 }
    }
    return toStatus(reply, op)
  }
  return {
    ...makeTransport(call, (chunk) => ({ pcm16Base64: pcm16Base64(chunk) }), false),
    synth: makeSynthTransport(
      call,
      BRIDGE_SF2_CHUNK_BYTES,
      (chunk) => ({ sf2Base64: uint8Base64(chunk) }),
      true,
      false,
    ),
  }
}
