/**
 * The DAW's MIDI in the plugin (issue #712). The engine changes scene and works the Looper by itself, so
 * that works with the window closed; everything else a pedal can be mapped to needs
 * the window, which gets a copy of the messages here. Dressed up like the desktop
 * shell's MIDI (nativeMidi.ts), with the DAW as the only input.
 */
import type { OpenAxeBridge, OpenAxeSceneMapping } from '../native/openaxe'
import { SceneNavigator } from '../scenes/sceneNavigator'
import { useMidiStore } from '../state/midiStore'
import { LOOPER_ACTIONS } from '../engine/looper'
import type { MidiAction } from './actions'
import { openNativeMidi, type NativeMidiSession } from './nativeMidi'

export const HOST_MIDI_ID = 'daw'
const POLL_MS = 30

const ENGINE_ACTIONS = ['slot', 'nextSlot', 'prevSlot', 'looper']

/** Whether the engine has already done this for a message from the DAW. */
export function doneByEngine(deviceId: string | undefined, action: MidiAction): boolean {
  return deviceId === HOST_MIDI_ID && ENGINE_ACTIONS.includes(action.kind)
}

/** The mappings the engine acts on, given what is on for the DAW in the MIDI settings. */
function sceneMappings(): OpenAxeSceneMapping[] {
  const { mappings, devices } = useMidiStore.getState()
  const daw = devices[HOST_MIDI_ID]
  if (daw && (!daw.enabled || daw.role === 'synth')) return []
  return mappings.flatMap(({ match, action, hasRelease }): OpenAxeSceneMapping[] => {
    if (match.deviceId && match.deviceId !== HOST_MIDI_ID) return []
    if (daw && daw.channel !== null && daw.channel !== match.channel) return []
    const { type, channel, number } = match
    if (action.kind === 'looper') {
      const command = LOOPER_ACTIONS.indexOf(action.command)
      return [{ type, channel, number, action: 'looper', command, hasRelease: hasRelease ?? false }]
    }
    if (action.kind !== 'slot' && action.kind !== 'nextSlot' && action.kind !== 'prevSlot') {
      return []
    }
    return [
      {
        type,
        channel,
        number,
        action: action.kind,
        ...(action.kind === 'slot' && { slot: action.slot }),
      },
    ]
  })
}

/** What the engine must not act on: all of it, or the notes the tab editor or THEORY take. */
export type HostMidiHold = 'none' | 'notes' | 'all'

/** `holding` is asked at the start and again by each setDevices. */
export async function openHostMidi(
  bridge: Pick<OpenAxeBridge, 'hostMidi'>,
  holding: () => HostMidiHold,
): Promise<NativeMidiSession> {
  const ok = () => Promise.resolve({ ok: true })
  // Reading once also drops what piled up before the window was there to hear it.
  let { sceneChanges } = await bridge.hostMidi({ op: 'poll' })

  let sent = ''
  const sendMappings = () => {
    // Before they have been read from storage, the DAW project's own stay.
    if (!useMidiStore.getState().loaded) return
    const mappings = sceneMappings()
    const next = JSON.stringify(mappings)
    if (next === sent) return
    sent = next
    void bridge.hostMidi({ op: 'map', mappings }).catch(() => {})
  }
  const unsubscribe = useMidiStore.subscribe(sendMappings)
  sendMappings()

  // Held rather than taken off the engine's list, which the DAW saves in the project.
  let held: HostMidiHold | null = null
  const sendHold = () => {
    const what = holding()
    if (what === held) return
    held = what
    void bridge.hostMidi({ op: 'hold', what }).catch(() => {})
  }
  sendHold()

  const session = await openNativeMidi(
    {
      midiInputs: () =>
        Promise.resolve({
          ok: true,
          available: true,
          backend: 'host',
          inputs: [{ id: HOST_MIDI_ID, name: 'DAW' }],
          selected: null,
          version: 1,
        }),
      midiSelectInput: ok,
      midiSetDevices: ok,
      midiPoll: async () => {
        const reply = await bridge.hostMidi({ op: 'poll' })
        if (reply.ok && reply.sceneChanges !== sceneChanges) {
          sceneChanges = reply.sceneChanges
          void SceneNavigator.selectPresetScene(reply.scene)
        }
        return {
          ok: reply.ok,
          version: 1,
          dropped: 0,
          events: (reply.events ?? []).map((bytes) => ({ input: HOST_MIDI_ID, bytes, ageMs: 0 })),
        }
      },
    },
    POLL_MS,
  )
  return {
    ...session,
    setDevices: sendHold,
    close() {
      unsubscribe()
      session.close()
    },
  }
}
