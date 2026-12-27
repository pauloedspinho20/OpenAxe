import { useCallback, useEffect, useRef, useState } from 'react'
import type { EffectParams } from '@/engine/blocks/Block'
import type { PresetBlock } from '@/presets/types'
import { useGraphStore } from '@/state/graphStore'

/**
 * The displayed param values for one block, and the setter that writes them.
 *
 * Shared by EffectParamsPanel (the inspector strip) and EffectDetailsDialog
 * (the full dialog). Both render the same schema against the same block.
 *
 * Local state is the source of truth for what is displayed, updated
 * optimistically on every change, rather than re-reading `block.getParams()`
 * after each edit: the underlying AudioParams ramp via `setTargetAtTime`, so
 * reading `.value` straight back would show a stale, not-yet-settled number
 * and make the knobs visually stutter.
 *
 * Writes go through graphStore, never straight to the live block.
 * bindGraphRig re-applies every block's stored params on each reconcile pass,
 * so a knob writing directly to the engine would be reverted to the store's
 * stale copy by the very next unrelated store change (adding some other
 * block, say).
 */
export function useBlockParamValues(blockId: string | null, block: PresetBlock | null) {
  const [values, setValues] = useState<EffectParams>(() => ({
    ...(block?.getParams() ?? {}),
    ...(blockId
      ? useGraphStore.getState().blocks.find((b) => b.id === blockId)?.params
      : undefined),
  }))

  // Direct reference selector: other blocks' edits keep this block's `params`
  // reference intact, so Zustand skips re-renders without JSON.stringify.
  // Keeps local values synced when the store changes from outside the knob:
  // undo, preset load, MIDI, automation.
  const storeParams = useGraphStore((s) =>
    blockId ? (s.blocks.find((b) => b.id === blockId)?.params ?? null) : null,
  )

  useEffect(() => {
    if (!storeParams) return
    setValues((prev) => {
      for (const [k, v] of Object.entries(storeParams)) {
        if (!Object.is(prev[k], v)) return { ...prev, ...storeParams }
      }
      return prev
    })
  }, [storeParams])

  // Switching blocks replaces the values outright rather than merging, so a
  // param the new block doesn't have can't linger from the previous one.
  useEffect(() => {
    const latest = blockId
      ? useGraphStore.getState().blocks.find((b) => b.id === blockId)?.params
      : undefined
    setValues({ ...(block?.getParams() ?? {}), ...(latest ?? {}) })
  }, [block, blockId])

  // So does another scene (issue #712) or channel (#731): a param it never set shows
  // its default, not the last one's value.
  const shown = useGraphStore(
    (s) => `${s.activeScene}:${s.blocks.find((b) => b.id === blockId)?.channel ?? ''}`,
  )
  const lastShown = useRef(shown)
  useEffect(() => {
    if (lastShown.current === shown) return
    lastShown.current = shown
    setValues({ ...storeParams })
  }, [shown, storeParams])

  const setParam = useCallback(
    (key: string, value: number | string) => {
      if (!blockId) return
      useGraphStore.getState().setBlockParams(blockId, { [key]: value })
      setValues((prev) => (Object.is(prev[key], value) ? prev : { ...prev, [key]: value }))
    },
    [blockId],
  )

  return { values, setParam }
}
