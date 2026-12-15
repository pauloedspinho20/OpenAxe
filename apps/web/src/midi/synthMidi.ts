/**
 * The MIDI note path into the core's synth blocks (issue #593), separate
 * from the mapping path in midiAccess.ts (both run for every message).
 *
 * Web MIDI hands messages to the main thread, which can be busy for a few
 * ms (a React render, a layout), so forwarding each message "now" would
 * turn that delay into timing jitter. Instead every message is scheduled a
 * fixed SYNTH_MIDI_SCHEDULE_MS after it was actually played (its
 * `event.timeStamp`): its age when it reaches us is subtracted, so a late
 * delivery is placed as if it had been on time. Jitter becomes a small
 * fixed latency; only a message older than the window plays late (as soon
 * as possible).
 *
 * The output timestamp (AudioContext.getOutputTimestamp) was the other
 * option, but it describes the audible clock - the worklet renders ahead
 * of it by the output latency, which would have to be estimated or added
 * to every note.
 */

/** How far behind the played time a message is scheduled. */
export const SYNTH_MIDI_SCHEDULE_MS = 10

/**
 * Frames from the start of the worklet's next render quantum at which a
 * message `ageMs` old should play. The core carries an offset past the
 * quantum into later ones.
 */
export function scheduleOffsetFrames(
  ageMs: number,
  sampleRate: number,
  scheduleMs: number = SYNTH_MIDI_SCHEDULE_MS,
): number {
  if (!Number.isFinite(ageMs) || !(sampleRate > 0)) return 0
  return Math.max(0, Math.round(((scheduleMs - Math.max(0, ageMs)) * sampleRate) / 1000))
}

/** How old a message is, from its MIDIMessageEvent.timeStamp (0 if the timestamp is missing or in the future). */
export function messageAgeMs(timeStamp: number, now: number): number {
  if (!Number.isFinite(timeStamp) || timeStamp <= 0) return 0
  return Math.max(0, now - timeStamp)
}

/**
 * Whether a message is one a synth block can use: channel messages, plus
 * transport stop (0xFC) and reset (0xFF), both "all notes off". Clock,
 * active sensing and SysEx - by far the busiest traffic on many setups -
 * never leave the main thread.
 */
export function isSynthMidiMessage(data: Uint8Array): boolean {
  const status = data[0]
  if (status === undefined) return false
  return (status >= 0x80 && status < 0xf0) || status === 0xfc || status === 0xff
}

/** Receives one message and its MIDIMessageEvent.timeStamp; the rig turns that into a frame offset. */
export type SynthMidiSink = (data: Uint8Array, timeStamp: number) => void

let sink: SynthMidiSink | null = null

/** The rig registers itself here; null clears. Returns the unregister (a no-op once another sink replaced it). */
export function setSynthMidiSink(next: SynthMidiSink | null): () => void {
  sink = next
  return () => {
    if (sink === next) sink = null
  }
}

/** Called by midiAccess for every incoming message, before any mapping logic. */
export function forwardSynthMidi(data: Uint8Array, timeStamp: number): void {
  if (sink && isSynthMidiMessage(data)) sink(data, timeStamp)
}
