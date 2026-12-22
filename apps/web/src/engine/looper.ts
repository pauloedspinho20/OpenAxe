/**
 * The Looper as the app sees it (issue #716). The core does the work
 * (packages/core/include/openaxe/dsp/looper.h); a rig holds one, so everything here
 * means "the Looper" and never a block id.
 */

/** What a button or a footswitch can do, in the order of the core's OpenAxeLooperCommand. */
export const LOOPER_ACTIONS = [
  'record',
  'play',
  'overdub',
  'stop',
  'undo', // and redo
  'clear',
  'halfSpeed',
  'reverse',
  'once',
  'cycle', // one switch for everything; the only one that also acts on release
] as const
export type LooperAction = (typeof LOOPER_ACTIONS)[number]

/** OpenAxeLooperState, then the wait for a bar line that tempo sync adds (issue #718). */
const LOOPER_STATES = ['empty', 'recording', 'playing', 'overdubbing', 'stopped', 'armed'] as const
export type LooperState = (typeof LOOPER_STATES)[number]

export interface LooperStatus {
  state: LooperState
  /** Seconds into the loop. */
  position: number
  /** Seconds; grows while recording. */
  length: number
  /** The longest loop, in seconds. 0 when its memory could not be reserved. */
  maxLength: number
  halfSpeed: boolean
  reverse: boolean
  once: boolean
  canUndo: boolean
  canRedo: boolean
  /** The loop has something in it that is not in the library. */
  unsaved: boolean
}

/** Reads the core's OpenAxeLooperStatusField values. */
export function parseLooperStatus(
  fields: readonly number[] | null | undefined,
  sampleRate: number,
): LooperStatus | null {
  if (!fields || !(sampleRate > 0)) return null
  const [state = 0, position = 0, length = 0, max = 0, half, reverse, once, undo, redo, unsaved] =
    fields
  return {
    state: LOOPER_STATES[state] ?? 'empty',
    position: position / sampleRate,
    length: length / sampleRate,
    maxLength: max / sampleRate,
    halfSpeed: Boolean(half),
    reverse: Boolean(reverse),
    once: Boolean(once),
    canUndo: Boolean(undo),
    canRedo: Boolean(redo),
    unsaved: Boolean(unsaved),
  }
}

export interface LooperPedal {
  action: LooperAction
  /** False when the switch is let go. */
  pressed: boolean
  /** The switch is known to send a message when let go, so holding it means something. */
  hasRelease: boolean
  /** When it happened, on performance.now()'s clock. Leave out for "now". */
  timeStamp?: number | undefined
}

/** The part of a rig the Looper's controls use, on the web and in the native shells. */
export interface LooperRig {
  looperPedal(pedal: LooperPedal): void
  /** Null in a rig without a Looper. */
  getLooperStatus(): Promise<LooperStatus | null>
}

/** Time for a cleared loop to fade out and leave the audio device's buffer. */
const FADE_OUT_MS = 50

/** A Looper about to be removed: its loop fades out instead of being cut off. */
export async function fadeOutLooper(rig: LooperRig): Promise<void> {
  rig.looperPedal({ action: 'clear', pressed: true, hasRelease: false })
  await new Promise((resolve) => setTimeout(resolve, FADE_OUT_MS))
}
