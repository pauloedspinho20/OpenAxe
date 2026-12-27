import { create } from 'zustand'
import type { Preset } from '../presets/types'

interface CurrentPresetState {
  /**
   * The last-known-persisted snapshot of the current preset - null when its place
   * in the list is empty, points at a deleted preset, or nothing has loaded yet.
   * This is the baseline the always-visible Save button diffs the live rig
   * against to decide whether there's anything to save (see PresetBar.tsx).
   */
  saved: Preset | null
  /** True while a preset is being loaded into the engine. */
  switching: boolean
  setSaved: (preset: Preset | null) => void
  setSwitching: (switching: boolean) => void
}

export const useCurrentPresetStore = create<CurrentPresetState>()((set) => ({
  saved: null,
  switching: false,
  setSaved: (preset) => set({ saved: preset }),
  setSwitching: (switching) => set({ switching }),
}))
