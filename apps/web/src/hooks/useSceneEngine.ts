import { useEffect, useRef } from 'react'
import type { GraphRig } from '../engine/GraphRig'
import type { EngineStatus } from './useAudioEngine'
import { SceneNavigator } from '../scenes/sceneNavigator'
import { usePresetBankStore } from '../state/presetBankStore'
import { placementMark } from '../state/placedBlocks'
import { clearStartMuted } from '../state/startMuted'

/**
 * The one React<->SceneNavigator seam: registers the live rig/context with
 * the navigator singleton whenever the engine powers on/off, and restores
 * whatever preset was active the moment the engine first comes up in
 * this session (once, keyed off the AudioContext identity so power-off then
 * back on restores again).
 */
export function useSceneEngine(
  rig: GraphRig | null,
  context: AudioContext | null,
  status: EngineStatus,
): void {
  const hydrated = usePresetBankStore((s) => s.hydrated)
  const restoredForRef = useRef<AudioContext | null>(null)
  const readyRef = useRef<{ context: AudioContext; mark: number } | null>(null)

  useEffect(() => {
    SceneNavigator.setTarget(rig && context ? { rig, context } : null)
    return () => SceneNavigator.setTarget(null)
  }, [rig, context])

  useEffect(() => {
    if (status !== 'ready' || !context) return
    // The grid is usable from here on, though the preset list may still be
    // loading: blocks placed in between are kept.
    if (readyRef.current?.context !== context) readyRef.current = { context, mark: placementMark() }
    if (!hydrated) return
    if (restoredForRef.current === context) return
    restoredForRef.current = context
    // Disarm the one-shot start-muted request once the boot restore (which
    // re-applies the active preset's mute) has settled.
    void Promise.resolve(SceneNavigator.reloadActive(readyRef.current.mark)).finally(
      clearStartMuted,
    )
  }, [status, context, hydrated])
}
