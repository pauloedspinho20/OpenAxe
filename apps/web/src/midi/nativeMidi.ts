/**
 * MIDI on the desktop shell (issue #594). The system webviews it runs in have
 * no Web MIDI, so the shell reads the ports itself (libremidi, see
 * packages/shared/bridge/midi_input.h) and this module dresses its bridge calls up
 * as the small slice of MIDIAccess that midiAccess.ts uses: an `inputs` map
 * whose entries get `onmidimessage`, plus `onstatechange` for hot-plug. The
 * mapping, learn and listener logic in midiAccess.ts then runs unchanged.
 *
 * Notes reach the synth blocks natively, scheduled against the audio clock,
 * before this module ever sees them; what arrives here is for the UI (rig
 * mappings, learn, the tab editor's step entry), so a poll is fast enough.
 */
import type { OpenAxeBridge, OpenAxeMidiDeviceRules } from '../native/openaxe'

/** How often the UI drains the shell's MIDI queue. */
export const NATIVE_MIDI_POLL_MS = 15

export interface MidiMessageLike {
  data: Uint8Array | null
  timeStamp: number
}

export interface MidiInputLike {
  id: string
  name?: string | null
  manufacturer?: string | null
  onmidimessage: ((event: MidiMessageLike) => void) | null
}

export interface MidiAccessLike {
  inputs: { values(): Iterable<MidiInputLike> }
  onstatechange: (() => void) | null
}

export interface NativeMidiSession {
  access: MidiAccessLike
  /** Tell the shell which input feeds the synth (null = all), mirroring the UI's binding. */
  select(id: string | null): void
  /** Push per-device routing rules (enabled set, channel filter, rig/synth role) to the shell. */
  setDevices(rules: OpenAxeMidiDeviceRules): void
  /** Release any stuck synth notes natively. */
  allNotesOff(): void
  close(): void
}

type MidiBridge = Pick<OpenAxeBridge, 'midiInputs' | 'midiSelectInput' | 'midiPoll'> &
  Partial<Pick<OpenAxeBridge, 'midiSetDevices' | 'midiAllNotesOff'>>

/**
 * Starts the shell's MIDI backend and returns a MIDIAccess look-alike, or
 * throws when the host has no MIDI stack (the caller reports it like a
 * denied browser permission).
 */
export async function openNativeMidi(
  bridge: MidiBridge,
  pollMs = NATIVE_MIDI_POLL_MS,
): Promise<NativeMidiSession> {
  const first = await bridge.midiInputs()
  if (!first.ok || !first.available) {
    throw new Error(first.error ?? 'No MIDI system is available on this computer.')
  }

  const inputs = new Map<string, MidiInputLike>()
  const access: MidiAccessLike = { inputs, onstatechange: null }
  let version = -1
  let closed = false
  let polling = false

  const applyPorts = (ports: Array<{ id: string; name: string }>, nextVersion: number) => {
    version = nextVersion
    const seen = new Set<string>()
    for (const port of ports) {
      seen.add(port.id)
      // Keep the existing object for a port that stayed, so its binding survives.
      if (!inputs.has(port.id)) {
        inputs.set(port.id, { id: port.id, name: port.name, manufacturer: '', onmidimessage: null })
      }
    }
    for (const id of [...inputs.keys()]) if (!seen.has(id)) inputs.delete(id)
    access.onstatechange?.()
  }
  applyPorts(first.inputs, first.version)

  const poll = async () => {
    if (closed || polling) return
    polling = true
    try {
      const reply = await bridge.midiPoll()
      if (closed || !reply.ok) return
      if (reply.version !== version) {
        const listed = await bridge.midiInputs()
        if (closed) return
        if (listed.ok) applyPorts(listed.inputs, listed.version)
      }
      const now = performance.now()
      for (const event of reply.events) {
        inputs.get(event.input)?.onmidimessage?.({
          data: Uint8Array.from(event.bytes),
          timeStamp: now - event.ageMs,
        })
      }
    } catch {
      // A failed poll (shell busy, window closing) is retried on the next tick.
    } finally {
      polling = false
    }
  }
  const timer = setInterval(() => void poll(), pollMs)

  return {
    access,
    select(id) {
      void bridge.midiSelectInput({ id }).catch(() => {})
    },
    setDevices(rules) {
      if (bridge.midiSetDevices) {
        void bridge.midiSetDevices(rules).catch(() => {})
      } else {
        const enabled = rules.devices.filter((d) => d.enabled)
        const id = !rules.defaultEnabled && enabled.length === 1 ? enabled[0]!.id : null
        void bridge.midiSelectInput({ id }).catch(() => {})
      }
    },
    allNotesOff() {
      if (bridge.midiAllNotesOff) {
        void bridge.midiAllNotesOff().catch(() => {})
      }
    },
    close() {
      closed = true
      clearInterval(timer)
    },
  }
}
