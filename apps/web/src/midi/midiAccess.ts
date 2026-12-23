/**
 * A plain module holding the MIDIAccess singleton and its listeners - not a
 * hook. A MIDI connection is session-lifetime hardware state; a hook would
 * mean StrictMode double-invoking requestMIDIAccess() and re-subscribing
 * listeners on every unrelated re-render. See useMidiEngine.ts for the one
 * React seam (config load + auto-connect on mount).
 */
import { toast } from '@openaxe/ui'
import { actionKey, actionLabel } from './actions'
import { executeMidiAction, executeMidiParamAction } from './dispatch'
import {
  findMapping,
  formatMidiMatch,
  isTriggerEdge,
  matchKey,
  parseMidiMessage,
  parseMidiRelease,
} from './message'
import { sendLooperPedal } from './looperPedal'
import { LOOPER_ACTIONS } from '../engine/looper'
import { doneByEngine, openHostMidi, type HostMidiHold } from './hostMidi'
import { openNativeMidi } from './nativeMidi'
import { forwardSynthMidi } from './synthMidi'
import {
  getOpenAxe,
  getShellKind,
  type OpenAxeLooperPedal,
  type OpenAxeMidiDeviceRules,
} from '../native/openaxe'
import { useMidiManager } from '../state/midiManager'
import { getDeviceDisplayName, useMidiStore } from '../state/midiStore'
import type { MidiAction } from './actions'
import type {
  MidiAccessLike,
  MidiInputLike,
  MidiMessageLike,
  NativeMidiSession,
} from './nativeMidi'
import {
  CAMERA_MIDI_DEVICE_ID,
  type MidiDeviceConfig,
  type MidiMatch,
  type MidiMessage,
} from './types'

const LEARN_TIMEOUT_MS = 15000

// Web MIDI's MIDIAccess in a browser; the desktop shell's bridge-backed
// look-alike there (nativeMidi.ts, issue #594) - both drive the same code below.
let access: MidiAccessLike | null = null
let nativeSession: NativeMidiSession | null = null
const boundInputs = new Set<MidiInputLike>()
const learnTimeouts = new Map<string, ReturnType<typeof setTimeout>>()

/** The plugin's MIDI comes from the DAW (issue #712). */
function usesHostMidi(): boolean {
  return getShellKind() === 'plugin'
}

/** Every shell reads MIDI natively (their webviews have no Web MIDI). */
function usesNativeMidi(): boolean {
  return getShellKind() !== 'web'
}

export function isMidiSupported(): boolean {
  if (usesNativeMidi()) return true
  return typeof navigator !== 'undefined' && 'requestMIDIAccess' in navigator
}

/** Call from a user gesture (a button click) - browsers require one for the permission prompt. */
export async function requestMidiAccess(): Promise<void> {
  if (usesNativeMidi()) {
    await connectNativeMidi()
    return
  }
  if (!isMidiSupported()) {
    useMidiStore
      .getState()
      .setPermission('denied', "This browser doesn't support the Web MIDI API.")
    return
  }
  try {
    // Never request sysex - it triggers a scarier permission prompt and nothing here needs it.
    const webAccess = await navigator.requestMIDIAccess({ sysex: false })
    // The DOM types declare onmidimessage's argument as the full
    // MIDIMessageEvent; handleMessage only reads its data and timeStamp.
    access = webAccess as unknown as MidiAccessLike
    access.onstatechange = refreshInputs
    refreshInputs()
    useMidiStore.getState().setPermission('granted')
  } catch (err) {
    access = null
    useMidiStore
      .getState()
      .setPermission('denied', err instanceof Error ? err.message : String(err))
  }
}

/**
 * Silently connects only if the user already granted MIDI access in a past
 * session - never prompts unprompted on page load. Wrapped in try/catch
 * since Firefox/Safari/jsdom don't support querying this permission name.
 */
export async function autoConnectIfPermitted(): Promise<void> {
  // No permission prompt on desktop: connect straight away.
  if (usesNativeMidi()) {
    await connectNativeMidi()
    return
  }
  if (!isMidiSupported()) return
  try {
    const status = await navigator.permissions?.query({ name: 'midi' as PermissionName })
    if (status?.state === 'granted') await requestMidiAccess()
  } catch {
    // Permission name unsupported here - fine, just don't auto-connect.
  }
}

async function connectNativeMidi(): Promise<void> {
  const bridge = getOpenAxe()
  if (!bridge) return
  if (nativeSession) return
  try {
    nativeSession = await (usesHostMidi()
      ? openHostMidi(bridge, hostMidiHold)
      : openNativeMidi(bridge))
    access = nativeSession.access
    access.onstatechange = refreshInputs
    refreshInputs()
    useMidiStore.getState().setPermission('granted')
  } catch (err) {
    nativeSession = null
    access = null
    useMidiStore
      .getState()
      .setPermission('denied', err instanceof Error ? err.message : String(err))
  }
}

export function disconnectMidi(): void {
  for (const input of boundInputs) input.onmidimessage = null
  boundInputs.clear()
  if (access) access.onstatechange = null
  access = null
  nativeSession?.close()
  nativeSession = null
}

function isHardwareDeviceEnabled(
  id: string,
  devices: Record<string, MidiDeviceConfig>,
  autoEnableNewDevices: boolean,
): boolean {
  const cfg = devices[id]
  if (cfg) return cfg.enabled
  return autoEnableNewDevices
}

/** Mappings are being edited or learned. */
function editingMappings(): boolean {
  return useMidiStore.getState().learning !== null || useMidiManager.getState().open
}

function hostMidiHold(): HostMidiHold {
  if (editingMappings()) return 'all'
  return noteListeners.size > 0 ? 'notes' : 'none'
}

function buildNativeRules(): OpenAxeMidiDeviceRules {
  const state = useMidiStore.getState()
  return {
    defaultEnabled: state.autoEnableNewDevices,
    devices: Object.values(state.devices)
      .filter((d) => !d.virtual)
      .map((d) => ({
        id: d.id,
        enabled: d.enabled,
        channel: d.channel,
        role: d.role,
      })),
    looper: looperPedals(),
  }
}

/**
 * The footswitches the desktop shell acts on by itself, so that a loop is timed by the
 * presses (issue #716). None while mappings are being edited or learned, as on the web.
 */
function looperPedals(): OpenAxeLooperPedal[] {
  const { mappings } = useMidiStore.getState()
  if (editingMappings()) return []
  const bare = (m: MidiMatch) => matchKey({ ...m, deviceId: null })
  const looper = new Set(
    mappings.filter((m) => m.action.kind === 'looper').map((m) => bare(m.match)),
  )
  return mappings.flatMap(({ match, action, hasRelease }) => {
    const command = action.kind === 'looper' ? LOOPER_ACTIONS.indexOf(action.command) : -1
    // One input's own mapping of the same switch hides a Looper one for any input.
    if (command < 0 && !(match.deviceId && looper.has(bare(match)))) return []
    // The tab editor and THEORY are taking the notes.
    if (match.type === 'noteon' && noteListeners.size > 0) return []
    const { type, channel, number, deviceId } = match
    return [
      {
        type,
        channel,
        number,
        command,
        hasRelease: hasRelease ?? false,
        ...(deviceId && { input: deviceId }),
      },
    ]
  })
}

function sendNativeRules(): void {
  nativeSession?.setDevices(buildNativeRules())
}

function refreshInputs(): void {
  if (!access) return
  const inputs = Array.from(access.inputs.values()).map((input) => ({
    id: input.id,
    name: input.name ?? input.manufacturer ?? input.id,
  }))
  useMidiStore.getState().setInputs(inputs)
  bindInputs()
}

/** Binds every enabled hardware input and mirrors per-device rules to the desktop shell. */
function bindInputs(): void {
  if (!access) return
  for (const input of boundInputs) input.onmidimessage = null
  boundInputs.clear()

  const state = useMidiStore.getState()
  sendNativeRules()

  for (const input of access.inputs.values()) {
    if (!isHardwareDeviceEnabled(input.id, state.devices, state.autoEnableNewDevices)) continue
    const inputId = input.id
    const inputName = input.name ?? input.manufacturer ?? input.id
    input.onmidimessage = (event) => handleHardwareMessage(inputId, inputName, event)
    boundInputs.add(input)
  }
}

useMidiStore.subscribe((state, prev) => {
  if (
    state.selectedInputId !== prev.selectedInputId ||
    state.devices !== prev.devices ||
    state.autoEnableNewDevices !== prev.autoEnableNewDevices
  ) {
    bindInputs()
  } else if (state.mappings !== prev.mappings || state.learning !== prev.learning) {
    sendNativeRules()
  }
})
useMidiManager.subscribe((state, prev) => {
  if (state.open !== prev.open) sendNativeRules()
})

/** Returns true when it consumed the note (no rig mapping fires for it). */
export type NoteListener = (note: number, velocity: number) => boolean
const noteListeners = new Set<NoteListener>()

/**
 * Listen to note-ons (e.g. the tab editor's MIDI step entry). While a
 * listener consumes notes, note mappings don't fire. Returns the unsubscribe.
 */
export function onMidiNote(listener: NoteListener): () => void {
  noteListeners.add(listener)
  sendNativeRules()
  return () => {
    noteListeners.delete(listener)
    sendNativeRules()
  }
}

/** Returns true when it consumed the CC (no rig mapping fires for it). */
export type CcListener = (message: MidiMessage) => boolean
const ccListeners = new Set<CcListener>()

/**
 * Listen to control changes (e.g. the VISUALS view's own MIDI learn and
 * param bindings). Not called while the rig's own Learn is armed. Returns
 * the unsubscribe.
 */
export function onMidiCc(listener: CcListener): () => void {
  ccListeners.add(listener)
  return () => ccListeners.delete(listener)
}

function getEffectiveDeviceConfig(deviceId: string): MidiDeviceConfig | null {
  const state = useMidiStore.getState()
  return state.devices[deviceId] ?? null
}

function passesChannelFilter(channel: number, cfg: MidiDeviceConfig | null): boolean {
  if (!cfg || cfg.channel === null) return true
  return cfg.channel === channel
}

function allowsSynth(cfg: MidiDeviceConfig | null): boolean {
  return !cfg || cfg.role === 'both' || cfg.role === 'synth'
}

function allowsRig(cfg: MidiDeviceConfig | null): boolean {
  return !cfg || cfg.role === 'both' || cfg.role === 'rig'
}

function handleHardwareMessage(inputId: string, inputName: string, event: MidiMessageLike): void {
  const state = useMidiStore.getState()
  const cfg = getEffectiveDeviceConfig(inputId)
  if (cfg && !cfg.enabled) return

  // Apply channel filter to raw synth forwarding on web as well.
  const status = event.data?.[0]
  const rawChannel = status !== undefined && status >= 0x80 && status < 0xf0 ? status & 0x0f : null
  if (
    event.data &&
    allowsSynth(cfg) &&
    (rawChannel === null || passesChannelFilter(rawChannel, cfg))
  ) {
    // On desktop no sink is registered (the shell already fed the synth), so
    // this is a no-op there rather than a second copy of each note.
    forwardSynthMidi(event.data, event.timeStamp)
  }

  const released = parseMidiRelease(event.data)
  if (released && allowsRig(cfg) && passesChannelFilter(released.channel, cfg)) {
    handleRelease({ ...released, deviceId: inputId }, event.timeStamp)
  }

  const parsed = parseMidiMessage(event.data)
  if (!parsed) return
  if (!passesChannelFilter(parsed.channel, cfg)) return

  const deviceName = getDeviceDisplayName(state.devices, state.inputs, inputId) || inputName
  const message: MidiMessage = {
    ...parsed,
    deviceId: inputId,
    deviceName,
    timestamp: Date.now(),
    eventTime: event.timeStamp,
  }
  dispatchDecodedMessage(message, cfg)
}

/** Whether the shell has already done this, straight from its own MIDI thread. */
function doneByShell(deviceId: string | undefined, action: MidiAction): boolean {
  if (doneByEngine(deviceId, action)) return true
  return (
    action.kind === 'looper' &&
    usesNativeMidi() &&
    !usesHostMidi() &&
    deviceId !== CAMERA_MIDI_DEVICE_ID
  )
}

/**
 * A mapped Looper switch was let go. The first time shows that it is one that can be
 * held; from then on the Looper hears about it. Sent even while mappings are being
 * edited, or a switch pressed just before would count as held.
 */
function handleRelease(released: MidiMatch & { deviceId: string }, timeStamp: number): void {
  const hit = findMapping(useMidiStore.getState().mappings, released)
  if (hit?.action.kind !== 'looper') return
  if (!hit.hasRelease) {
    useMidiStore.getState().noteRelease(hit.id)
  } else if (!doneByShell(released.deviceId, hit.action)) {
    sendLooperPedal({ action: hit.action.command, pressed: false, hasRelease: true, timeStamp })
  }
}

/**
 * The device a learned mapping listens to. The Camera is always named (a match
 * without a device never hears it). Hardware is named only when two or more
 * inputs are on, so two pedals sending the same CC can do different things;
 * with one, the mapping keeps working when that pedal is replaced.
 */
export function learnedDeviceScope(message: MidiMessage): { deviceId?: string } {
  if (!message.deviceId) return {}
  if (message.deviceId === CAMERA_MIDI_DEVICE_ID) return { deviceId: message.deviceId }
  const { inputs, devices, autoEnableNewDevices } = useMidiStore.getState()
  const enabled = inputs.filter((i) => isHardwareDeviceEnabled(i.id, devices, autoEnableNewDevices))
  return enabled.length > 1 ? { deviceId: message.deviceId } : {}
}

/**
 * Entry point for the virtual Camera MIDI device (PRD §6.2 I3, §9 A5–A6).
 * Camera triggers and sweeps are CC-only (never note-ons, so THEORY Listen mode
 * and the tab editor never score them as playing).
 */
export function emitVirtualMidiMessage(input: {
  channel: number
  number: number
  value: number
  normalizedValue?: number
  /** Whether this message may act on the rig now. VISUALS and MIDI Learn always hear it. */
  rigAllowed: boolean
}): void {
  if (getShellKind() === 'plugin') return
  const state = useMidiStore.getState()
  const cfg = state.devices[CAMERA_MIDI_DEVICE_ID] ?? null
  if (cfg && !cfg.enabled) return
  if (!passesChannelFilter(input.channel, cfg)) return

  const message: MidiMessage = {
    type: 'cc',
    channel: input.channel,
    number: input.number,
    value: Math.min(127, Math.max(0, Math.round(input.value))),
    ...(input.normalizedValue !== undefined ? { normalizedValue: input.normalizedValue } : {}),
    deviceId: CAMERA_MIDI_DEVICE_ID,
    deviceName: getDeviceDisplayName(state.devices, state.inputs, CAMERA_MIDI_DEVICE_ID),
    timestamp: Date.now(),
    eventTime: performance.now(),
  }
  if (message.value < 64) {
    const { type, channel, number } = message
    handleRelease({ type, channel, number, deviceId: CAMERA_MIDI_DEVICE_ID }, performance.now())
  }
  dispatchDecodedMessage(message, cfg, input.rigAllowed)
}

/** The rig action a camera controller number is mapped to, by name, or null. */
export function describeVirtualMidi(number: number): string | null {
  const { devices, mappings } = useMidiStore.getState()
  const cfg = devices[CAMERA_MIDI_DEVICE_ID] ?? null
  if ((cfg && !cfg.enabled) || !allowsRig(cfg)) return null
  const hit = mappings.find(
    (m) =>
      m.match.deviceId === CAMERA_MIDI_DEVICE_ID &&
      m.match.type === 'cc' &&
      m.match.number === number,
  )
  return hit ? actionLabel(hit.action) : null
}

function dispatchDecodedMessage(
  message: MidiMessage,
  cfg: MidiDeviceConfig | null,
  rigAllowed = true,
): void {
  const store = useMidiStore.getState()
  store.setLastMessage(message)
  store.recordMonitorEntry(message)

  if (!allowsRig(cfg)) return

  if (message.type === 'cc' && !store.learning) {
    let consumed = false
    for (const l of ccListeners) consumed = l(message) || consumed
    if (consumed) return
  }

  if (message.type === 'noteon' && message.deviceId !== CAMERA_MIDI_DEVICE_ID && !store.learning) {
    let consumed = false
    for (const l of noteListeners) consumed = l(message.number, message.value) || consumed
    if (consumed) return
  }

  const learning = useMidiStore.getState().learning
  if (learning) {
    // Param targets learn CC only - a note or PC has no value to sweep a
    // knob with, so binding one would create a dead mapping. Param learns
    // also skip the trigger-edge gate: a CC resting below 64 is still a
    // perfectly good knob binding.
    if (learning.action.kind === 'param') {
      if (message.type !== 'cc') return
      // Camera gestures are on/off. A knob follows a movement through "Control
      // with camera…", where the user picks which one.
      if (message.deviceId === CAMERA_MIDI_DEVICE_ID) return
    } else if (!isTriggerEdge(message)) {
      return
    }
    const existingTimer = learnTimeouts.get(learning.actionKey)
    if (existingTimer) {
      clearTimeout(existingTimer)
      learnTimeouts.delete(learning.actionKey)
    }
    const match = {
      type: message.type,
      channel: message.channel,
      number: message.number,
      ...learnedDeviceScope(message),
    }
    const displaced = useMidiStore.getState().completeLearn(match)
    if (displaced) {
      const label = formatMidiMatch(match, match.deviceId ? message.deviceName : undefined)
      toast.info(
        `Reassigned ${label} from ${actionLabel(displaced.action)} to ${actionLabel(learning.action)}`,
      )
    }
    return
  }

  // While the mapping modal is open, test presses shouldn't yank the live rig.
  if (useMidiManager.getState().open) return
  if (!rigAllowed) return

  const mappings = useMidiStore.getState().mappings
  const hit = findMapping(mappings, message)
  if (!hit) return
  if (hit.action.kind === 'param') {
    // Continuous: every CC value moves the knob, not just the trigger edge.
    if (message.type !== 'cc') return
    if (message.normalizedValue !== undefined) {
      executeMidiParamAction(
        hit.action.blockId,
        hit.action.paramKey,
        message.value,
        message.normalizedValue,
      )
    } else {
      executeMidiParamAction(hit.action.blockId, hit.action.paramKey, message.value)
    }
    return
  }
  if (!isTriggerEdge(message) || doneByShell(message.deviceId, hit.action)) return
  executeMidiAction(hit.action, { hasRelease: hit.hasRelease, timeStamp: message.eventTime })
}

/** Releases any stuck synth notes across web and desktop (PRD §6.2 I6). */
export function sendAllNotesOff(): void {
  if (usesNativeMidi()) {
    nativeSession?.allNotesOff()
    return
  }
  const now = typeof performance !== 'undefined' ? performance.now() : 0
  for (let ch = 0; ch < 16; ch++) {
    forwardSynthMidi(new Uint8Array([0xb0 | ch, 123, 0]), now)
  }
  forwardSynthMidi(new Uint8Array([0xff]), now)
}

/** Arms Learn for `action`, auto-cancelling (keyed, so a stale timer can't cancel a newer learn) after 15s. */
export function armLearn(action: MidiAction): void {
  const previous = useMidiStore.getState().startLearn(action)
  if (previous) {
    const prevTimer = learnTimeouts.get(previous.actionKey)
    if (prevTimer) {
      clearTimeout(prevTimer)
      learnTimeouts.delete(previous.actionKey)
    }
  }
  const key = actionKey(action)
  const existing = learnTimeouts.get(key)
  if (existing) clearTimeout(existing)
  learnTimeouts.set(
    key,
    setTimeout(() => {
      learnTimeouts.delete(key)
      useMidiStore.getState().cancelLearn(key)
    }, LEARN_TIMEOUT_MS),
  )
}
