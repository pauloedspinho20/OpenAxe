import { useEffect } from 'react'
import { getShellKind } from '../native/openaxe'
import { useSettingsStore } from '../state/settingsStore'

/**
 * Whether captures run at twice their rate (#574), and how to change it. A plugin
 * instance keeps its own answer with the project, so that it renders the same without
 * this window; everywhere else it is a setting of the app. Null: not known yet.
 */
export function useCaptureOversampling(): [boolean | null, (on: boolean) => void] {
  const isPluginShell = getShellKind() === 'plugin'
  const on = useSettingsStore((s) =>
    isPluginShell ? s.instanceOversampling : s.oversampleCaptures,
  )
  const set = useSettingsStore((s) =>
    isPluginShell ? s.setInstanceOversampling : s.setOversampleCaptures,
  )
  return [on, set]
}

/** Keeps the engine's oversampling as chosen. */
export function useCaptureOversamplingSync(
  rig: { setModelOversampling?: (on: boolean) => void } | null,
): void {
  const [on] = useCaptureOversampling()
  useEffect(() => {
    if (on !== null) rig?.setModelOversampling?.(on)
  }, [rig, on])
}
