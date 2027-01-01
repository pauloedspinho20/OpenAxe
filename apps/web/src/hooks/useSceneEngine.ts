import { useEffect, useRef, useState } from 'react'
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
 *
 * Returns whether that first rig is still to come, from the moment the engine starts.
 */
export function useSceneEngine(
  rig: GraphRig | null,
  context: AudioContext | null,
  status: EngineStatus,
): boolean {
  const hydrated = usePresetBankStore((s) => s.hydrated)
  const restoredForRef = useRef<AudioContext | null>(null)
  const [restoredFor, setRestoredFor] = useState<AudioContext | null>(null)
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
    void Promise.resolve(SceneNavigator.reloadActive(readyRef.current.mark)).finally(() => {
      clearStartMuted()
      setRestoredFor(context)
    })
  }, [status, context, hydrated])

  // Without a preset list there is nothing to restore until first-run setup has made one.
  return status === 'starting' || (status === 'ready' && hydrated && restoredFor !== context)
}
