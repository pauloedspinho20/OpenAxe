import { useEffect } from 'react'
import type { GraphRig } from '../engine/GraphRig'
import { getShellKind } from '../native/openaxe'
import { shouldWarnBeforeDiscarding } from '../presets/unsavedChanges'

/**
 * Closing or reloading the browser tab with unsaved preset edits shows the
 * browser's own "Leave site?" prompt - the same question the preset bar and
 * the Preset Manager ask, and switched off by the same setting
 * (Settings → General → "Warn about unsaved changes").
 *
 * Web only. The desktop shell and the plugin host their UI in a webview
 * whose window close does not go through `beforeunload`'s prompt, so they
 * would need their own close hook.
 *
 * The check runs only when the tab is actually closing, so it costs nothing
 * while playing.
 */
export function useUnsavedChangesUnloadGuard(rig: GraphRig | null): void {
  useEffect(() => {
    if (getShellKind() !== 'web') return
    const onBeforeUnload = (e: BeforeUnloadEvent) => {
      if (!shouldWarnBeforeDiscarding(rig)) return
      e.preventDefault()
      // Older browsers need returnValue set as well to show the prompt.
      e.returnValue = ''
    }
    window.addEventListener('beforeunload', onBeforeUnload)
    return () => window.removeEventListener('beforeunload', onBeforeUnload)
  }, [rig])
}
