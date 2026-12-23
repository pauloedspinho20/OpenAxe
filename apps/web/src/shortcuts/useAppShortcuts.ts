import { useEffect, useRef } from 'react'
import type { AppViewId } from '../appViews'
import { isRelayKind } from '../engine/blocks/relays'
import { isEditableTarget } from '../hooks/useSceneHotkeys'
import { toggleTheme } from '../hooks/useTheme'
import { sendLooperPedal } from '../midi/looperPedal'
import { useGlobalMixerStore } from '../state/globalMixerStore'
import { useGraphStore } from '../state/graphStore'
import { useMidiManager } from '../state/midiManager'
import { usePresetManager } from '../state/presetManager'
import { useSelection } from '../state/selection'
import { useSettingsStore } from '../state/settingsStore'
import { useTempoStore } from '../state/tempoStore'
import { SHORTCUTS, type ShortcutId } from './shortcuts'

export interface ShortcutAction {
  run: () => void
  /** For a key that opens a dialog: whether it is open, so the same key can close it. */
  isOpen?: () => boolean
}

/** Shortcuts whose state lives in a component, which registers them while mounted. */
type ComponentShortcutId = 'prevPreset' | 'nextPreset' | 'tuner' | 'camera'

const componentActions = new Map<ShortcutId, ShortcutAction>()

export function useShortcutAction(id: ComponentShortcutId, action: ShortcutAction): void {
  const latest = useRef(action)
  useEffect(() => {
    latest.current = action
  })
  useEffect(() => {
    const registered: ShortcutAction = {
      run: () => latest.current.run(),
      isOpen: () => latest.current.isOpen?.() ?? false,
    }
    componentActions.set(id, registered)
    return () => {
      if (componentActions.get(id) === registered) componentActions.delete(id)
    }
  }, [id])
}

function toggleSelectedBypass(): void {
  const { blocks, setBlockBypass } = useGraphStore.getState()
  const { selectedBlockId } = useSelection.getState()
  const block = blocks.find((b) => b.id === selectedBlockId)
  // The same blocks that have no power button in the inspector.
  if (!block || block.kind === 'mixer' || isRelayKind(block.kind)) return
  setBlockBypass(block.id, !block.bypass)
}

const STORE_ACTIONS: Record<Exclude<ShortcutId, ComponentShortcutId>, ShortcutAction> = {
  mixer: {
    run: () => useGlobalMixerStore.getState().toggle(),
    isOpen: () => useGlobalMixerStore.getState().isOpen,
  },
  metronome: {
    run: () => {
      const { metronomeOn, setMetronomeOn } = useTempoStore.getState()
      setMetronomeOn(!metronomeOn)
    },
  },
  tapTempo: { run: () => useTempoStore.getState().tap(performance.now()) },
  muteOutput: {
    run: () => {
      const { masterMuted, setMasterMuted } = useGraphStore.getState()
      setMasterMuted(!masterMuted)
    },
  },
  settings: {
    run: () => {
      const { open, openSettings, closeSettings } = useSettingsStore.getState()
      if (open) closeSettings()
      else openSettings()
    },
    isOpen: () => useSettingsStore.getState().open,
  },
  midi: {
    run: () => {
      const { open, openManager, closeManager } = useMidiManager.getState()
      if (open) closeManager()
      else openManager()
    },
    isOpen: () => useMidiManager.getState().open,
  },
  theme: { run: toggleTheme },
  presets: {
    run: () => {
      const { open, openManager, closeManager } = usePresetManager.getState()
      if (open) closeManager()
      else openManager()
    },
    isOpen: () => usePresetManager.getState().open,
  },
  bypassBlock: { run: toggleSelectedBypass },
  // The one-switch footswitch. A key has no hold, so it acts on the press alone.
  looper: { run: () => sendLooperPedal({ action: 'cycle', pressed: true, hasRelease: false }) },
}

const OPEN_DIALOGS = '[role="dialog"]:not([aria-hidden="true"])'
/** Places that use letter keys themselves: the tab editor, open lists and menus. */
const OWN_KEYS = '[data-tab-editor], [role="listbox"], [role="menu"]'

export interface AppShortcutsOptions {
  activeView: AppViewId
  /** The views on offer, in the order of the header: Shift+1 is the first. */
  views: readonly AppViewId[]
  selectView: (id: AppViewId) => void
  isPluginShell: boolean
  enabled: boolean
}

/** The single-key shortcuts in SHORTCUTS, and Shift+number for the views. */
export function useAppShortcuts(options: AppShortcutsOptions): void {
  const latest = useRef(options)
  useEffect(() => {
    latest.current = options
  })

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const { activeView, views, selectView, isPluginShell, enabled } = latest.current
      if (!enabled || e.defaultPrevented || e.repeat || e.isComposing) return
      if (e.metaKey || e.ctrlKey || e.altKey) return
      if (isEditableTarget(e.target) || isEditableTarget(document.activeElement)) return
      if (e.target instanceof Element && e.target.closest(OWN_KEYS)) return
      // The power-on screen and other true modals cover everything.
      if (document.querySelector('[aria-modal="true"]')) return
      const dialogs = document.querySelectorAll(OPEN_DIALOGS).length

      // By position, as Shift changes what the number keys type.
      const digit = e.shiftKey ? /^Digit([1-9])$/.exec(e.code) : null
      if (digit) {
        const view = views[Number(digit[1]) - 1]
        if (!view || dialogs > 0) return
        e.preventDefault()
        if (view !== activeView) selectView(view)
        return
      }

      const key = e.key.toLowerCase()
      const shortcut = SHORTCUTS.find((s) => s.key === key && (s.shift ?? false) === e.shiftKey)
      if (!shortcut) return
      if (shortcut.scope === 'rig' && activeView !== 'rig') return
      if (shortcut.notInPlugin && isPluginShell) return
      const action =
        componentActions.get(shortcut.id) ??
        (STORE_ACTIONS as Partial<Record<ShortcutId, ShortcutAction>>)[shortcut.id]
      if (!action) return
      // Over a dialog, a key may only close that dialog, not open another behind it.
      const closesOnlyDialog = dialogs === 1 && action.isOpen?.()
      if (dialogs > 0 && !shortcut.inDialogs && !closesOnlyDialog) return
      e.preventDefault()
      action.run()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])
}
