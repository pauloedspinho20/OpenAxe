/**
 * The app's single-key shortcuts. The key handler (useAppShortcuts) and the Keyboard
 * Shortcuts dialog both read this list, so a shortcut added here is listed too. Scenes
 * (1-8), undo/redo and the TABS/PLAYER transport have their own hooks.
 */
export type ShortcutId =
  | 'mixer'
  | 'metronome'
  | 'tapTempo'
  | 'muteOutput'
  | 'camera'
  | 'settings'
  | 'midi'
  | 'theme'
  | 'prevPreset'
  | 'nextPreset'
  | 'presets'
  | 'tuner'
  | 'bypassBlock'
  | 'looper'

export interface Shortcut {
  readonly id: ShortcutId
  /** `KeyboardEvent.key`, lower case. */
  readonly key: string
  readonly shift?: boolean
  readonly description: string
  /** 'rig' works in the RIG view only: the other views use some of these keys. */
  readonly scope: 'global' | 'rig'
  /** Also works while a dialog is open. The others would open something behind it. */
  readonly inDialogs?: boolean
  /** Not in the DAW plugin, which has no such feature. */
  readonly notInPlugin?: boolean
}

export const SHORTCUTS: readonly Shortcut[] = [
  {
    id: 'mixer',
    key: 'm',
    description: 'Open / close the Global Mixer',
    scope: 'global',
    notInPlugin: true,
  },
  {
    id: 'metronome',
    key: 'c',
    description: 'Metronome on / off',
    scope: 'global',
    inDialogs: true,
  },
  {
    id: 'tapTempo',
    key: 'c',
    shift: true,
    description: 'Tap tempo',
    scope: 'global',
    inDialogs: true,
  },
  {
    id: 'muteOutput',
    key: 'o',
    description: 'Mute / unmute the output',
    scope: 'global',
    inDialogs: true,
  },
  {
    id: 'camera',
    key: 'v',
    description: 'Camera on / off',
    scope: 'global',
    inDialogs: true,
    notInPlugin: true,
  },
  { id: 'settings', key: 's', description: 'Open / close Settings', scope: 'global' },
  { id: 'midi', key: 'i', description: 'Open / close the MIDI manager', scope: 'global' },
  {
    id: 'theme',
    key: 't',
    shift: true,
    description: 'Switch theme: dark / light',
    scope: 'global',
    inDialogs: true,
  },
  { id: 'prevPreset', key: '[', description: 'Previous preset', scope: 'rig' },
  { id: 'nextPreset', key: ']', description: 'Next preset', scope: 'rig' },
  { id: 'presets', key: 'p', description: 'Open / close the preset library', scope: 'rig' },
  { id: 'tuner', key: 't', description: 'Open / close the tuner', scope: 'rig' },
  { id: 'bypassBlock', key: 'b', description: 'Bypass / enable the selected block', scope: 'rig' },
  { id: 'looper', key: 'r', description: 'Looper: record, play, overdub', scope: 'rig' },
]

export function shortcutKeys(shortcut: Shortcut): string[] {
  const key = shortcut.key.toUpperCase()
  return shortcut.shift ? ['Shift', key] : [key]
}
