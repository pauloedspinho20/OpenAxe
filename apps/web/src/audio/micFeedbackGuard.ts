/**
 * Built-in mic + built-in speakers feedback guard (issue #422).
 *
 * A laptop's own microphone and its own speakers form a loop through the rig:
 * the amp's output comes out of the speakers, goes straight back into the mic
 * and howls. This module decides, from device names alone, whether the active
 * input/output pair is that loop. It works on plain {@link IODevice} rows, so
 * the web (MediaDevices labels) and the desktop shell (native device names)
 * share it.
 *
 * Deliberately narrow, so it stays out of the way:
 * - Both ends must look built-in. A built-in mic with headphones, an
 *   interface or any other output is fine; so is an interface input with the
 *   laptop speakers.
 * - Names that can't be read yet (the browser hides them until mic permission
 *   is granted) never match, so nothing fires until the names are known.
 * - `groupId` is not used: on desktop it is the backend API name, shared by
 *   every device, and on the web duplex interfaces group their input and
 *   output too.
 *
 * The guard only mutes the *live input* (see `liveInputGain`); DI takes,
 * backing tracks and everything else keep playing. One "Unmute anyway" click
 * adds the pair to `ioStore.micFeedbackAckedPairs` for the rest of the
 * session; after a reload the input starts muted and the notice shows again.
 */
import type { IODevice } from '../state/ioStore'

/** Words that mark either end of the pair as part of the computer itself. */
const BUILTIN_PATTERN = /built[\s_-]?in|internal|integrated|macbook|\bimac\b/i

/** Microphone-only names that are built in even without the words above. */
const BUILTIN_MIC_PATTERN =
  /facetime|isight|microphone array|mic(rophone)? array|array mic|front mic/i

/** Ends that are not the computer's own speakers, even when named "built-in". */
const NOT_SPEAKERS_PATTERN =
  /head(phone|set)|ear(phone|bud|piece)|airpods|line[\s_-]?out|hdmi|displayport|display audio|s\/?pdif|digital output|bluetooth|external/i

/** Prefixes Chrome adds to its pseudo-devices on Windows ("Default - …"). */
const ALIAS_PREFIX_PATTERN = /^(default|communications)\s+-\s+/i

/** Strip Chrome's alias prefix so `Default - X` and `X` are the same device. */
export function normalizeDeviceLabel(label: string): string {
  return label.replace(ALIAS_PREFIX_PATTERN, '').trim()
}

export function isBuiltinMicLabel(label: string): boolean {
  const name = normalizeDeviceLabel(label)
  if (name === '' || NOT_SPEAKERS_PATTERN.test(name)) return false
  return BUILTIN_PATTERN.test(name) || BUILTIN_MIC_PATTERN.test(name)
}

/**
 * Whether an output is the computer's own speakers. Windows names laptop
 * speakers after the codec ("Speakers (Realtek(R) Audio)") with no "built-in"
 * anywhere, so a plain "Speakers" output counts too - but only paired with an
 * input that is already a built-in mic, which is what the caller checks.
 */
export function isBuiltinSpeakersLabel(label: string): boolean {
  const name = normalizeDeviceLabel(label)
  if (name === '' || NOT_SPEAKERS_PATTERN.test(name)) return false
  return BUILTIN_PATTERN.test(name) || /^speakers?\b/i.test(name)
}

/**
 * The device a selection refers to. `''` is "Default input/output": the
 * native shell flags the OS default, Chrome lists a `default` pseudo-device,
 * and every browser lists the default first otherwise.
 */
export function resolveDevice(id: string, devices: IODevice[]): IODevice | null {
  if (id !== '') return devices.find((d) => d.deviceId === id) ?? null
  return (
    devices.find((d) => d.isDefault) ??
    devices.find((d) => d.deviceId === 'default') ??
    devices[0] ??
    null
  )
}

/** Stable key for a pair, by name - device ids change between sessions. */
export function feedbackPairKey(inputLabel: string, outputLabel: string): string {
  return `${normalizeDeviceLabel(inputLabel).toLowerCase()} -> ${normalizeDeviceLabel(outputLabel).toLowerCase()}`
}

export interface MicFeedbackPairState {
  inputDeviceId: string
  outputDeviceId: string
  inputDevices: IODevice[]
  outputDevices: IODevice[]
  micFeedbackAckedPairs: string[]
}

/**
 * The pair key when the selected input + output are the built-in mic and the
 * built-in speakers, otherwise `null`.
 */
export function builtinFeedbackPair(state: MicFeedbackPairState): string | null {
  const input = resolveDevice(state.inputDeviceId, state.inputDevices)
  const output = resolveDevice(state.outputDeviceId, state.outputDevices)
  if (!input || !output) return null
  if (!isBuiltinMicLabel(input.label) || !isBuiltinSpeakersLabel(output.label)) return null
  return feedbackPairKey(input.label, output.label)
}

/** True while the live input must stay muted: a risky pair nobody unmuted yet. */
export function isMicFeedbackMuted(state: MicFeedbackPairState): boolean {
  const pair = builtinFeedbackPair(state)
  return pair !== null && !state.micFeedbackAckedPairs.includes(pair)
}

/** The gain the live input should actually get: zero while the guard holds it. */
export function liveInputGain(state: MicFeedbackPairState & { inputGain: number }): number {
  return isMicFeedbackMuted(state) ? 0 : state.inputGain
}
