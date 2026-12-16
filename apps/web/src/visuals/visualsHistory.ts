/**
 * Undo/redo for the VISUALS view. It tracks the user's authored data in
 * useVisualsStore - per-scene params and audio routes, presets and MIDI
 * bindings - and deliberately not view state (selected scene, panel
 * visibility) or engine preferences (audio source, performance, recording).
 *
 * A slider drag or MIDI sweep writes the store many times a second, so
 * changes are coalesced: a burst settles for COALESCE_MS before it becomes
 * one undo step, and undo()/redo() flush a pending burst first.
 */
import { create } from 'zustand'

import { UndoStack } from '../state/undoStack'
import { useVisualsStore, type VisualsState } from './visualsStore'

export const COALESCE_MS = 400

type Snapshot = Pick<VisualsState, 'scenes' | 'presets' | 'activePreset' | 'midi'>

const take = (s: VisualsState): Snapshot => ({
  scenes: s.scenes,
  presets: s.presets,
  activePreset: s.activePreset,
  midi: s.midi,
})

const same = (a: Snapshot, b: Snapshot) =>
  a.scenes === b.scenes &&
  a.presets === b.presets &&
  a.activePreset === b.activePreset &&
  a.midi === b.midi

interface HistoryFlags {
  canUndo: boolean
  canRedo: boolean
}

export const useVisualsHistory = create<HistoryFlags>(() => ({ canUndo: false, canRedo: false }))

let stack = new UndoStack<Snapshot>(take(useVisualsStore.getState()), 100)
let pending = false
let applying = false
let timer: ReturnType<typeof setTimeout> | null = null

function publish() {
  useVisualsHistory.setState({ canUndo: pending || stack.canUndo(), canRedo: stack.canRedo() })
}

function flush() {
  if (timer) clearTimeout(timer)
  timer = null
  if (!pending) return
  pending = false
  stack.push(take(useVisualsStore.getState()))
  publish()
}

useVisualsStore.subscribe((state) => {
  if (applying) return
  if (same(take(state), pending ? take(state) : stack.value)) return
  pending = true
  if (timer) clearTimeout(timer)
  timer = setTimeout(flush, COALESCE_MS)
  publish()
})

function apply(snap: Snapshot | null) {
  if (!snap) return
  applying = true
  try {
    useVisualsStore.setState(snap)
  } finally {
    applying = false
  }
  publish()
}

export function undoVisuals(): void {
  flush()
  apply(stack.undo())
}

export function redoVisuals(): void {
  flush()
  apply(stack.redo())
}

/** Drops all history (tests). */
export function resetVisualsHistoryForTests(): void {
  if (timer) clearTimeout(timer)
  timer = null
  pending = false
  stack = new UndoStack<Snapshot>(take(useVisualsStore.getState()), 100)
  publish()
}
