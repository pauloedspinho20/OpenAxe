import { useEffect } from 'react'
import type { GraphRig } from '../engine/GraphRig'
import { getShellKind } from '../native/openaxe'

/**
 * Always asks for confirmation via the browser's native "Leave site?" prompt
 * when the user tries to close the tab, close the browser, or reload the page.
 *
 * Web only. The desktop shell and the plugin host their UI in a webview
 * whose window close does not go through `beforeunload`'s prompt, so they
 * stay out of this listener. The Vite dev server is left out too, where the
 * prompt would interrupt every full reload after a code change.
 */
export function useUnsavedChangesUnloadGuard(_rig: GraphRig | null): void {
  useEffect(() => {
    if (import.meta.env.DEV || getShellKind() !== 'web') return
    const onBeforeUnload = (e: BeforeUnloadEvent) => {
      e.preventDefault()
      // Cross-browser compatibility: Chromium/Safari/older browsers require
      // setting returnValue to an empty string to show the confirmation popup.
      e.returnValue = ''
    }
    window.addEventListener('beforeunload', onBeforeUnload)
    return () => window.removeEventListener('beforeunload', onBeforeUnload)
  }, [])
}
