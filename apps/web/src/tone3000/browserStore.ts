/**
 * Tone3000 feature is wired into the amp/cab "screens" of grid blocks. This
 * store tracks which block + slot an import is targeted at, so the modal
 * can decide how to present results (model vs IR) and where to route them
 * on import. Kept out of the app shell (#/route) state on purpose: it's a
 * transient UI concern.
 */
import { create } from 'zustand'
import type { DecodedMonoAudio } from './audioPrep'
import type { Tone3000LibraryEntry } from './library'
import type { Gear, Tone3000Slot } from './types'

export interface BrowserTarget {
  blockId: string
  slot: Tone3000Slot
  /** Locks the browser to this gear type - see Tone3000Browser, which hides the gear picker entirely when set. */
  gear: Gear
}

/** A choice for something other than a block in the live rig: whoever asked gets it back. */
export interface BrowserPick {
  slot: Tone3000Slot
  gear: Gear
  /** What the search starts with. */
  query: string
  onPick: (entry: Tone3000LibraryEntry) => void
}

/** Optional pre-decoded clip seeded from Looper or CAPTURE into Search by Audio. */
export interface SeedAudioClip {
  name: string
  audio: DecodedMonoAudio
  /** Optional paired dry DI recording (e.g. from CAPTURE) for higher Tone2Vec accuracy. */
  di?: DecodedMonoAudio | undefined
}

export interface Tone3000BrowserState {
  open: boolean
  target: BrowserTarget | null
  pick: BrowserPick | null
  /** Opened without a block to load into: on this type of gear, or on every type. */
  previewGear: Gear | 'all' | null
  seedAudio: SeedAudioClip | null
  openBrowser: (target: BrowserTarget) => void
  openPicker: (pick: BrowserPick) => void
  openPreview: (gear?: Gear | 'all') => void
  openAudioSearch: (seed: SeedAudioClip, targetOrGear?: BrowserTarget | Gear) => void
  clearSeedAudio: () => void
  closeBrowser: () => void
}

export const useTone3000Browser = create<Tone3000BrowserState>()((set) => ({
  open: false,
  target: null,
  pick: null,
  previewGear: null,
  seedAudio: null,
  openBrowser: (target) =>
    set({ open: true, target, pick: null, previewGear: null, seedAudio: null }),
  openPicker: (pick) => set({ open: true, target: null, pick, previewGear: null, seedAudio: null }),
  openPreview: (gear = 'amp') =>
    set({ open: true, target: null, pick: null, previewGear: gear, seedAudio: null }),
  openAudioSearch: (seed, targetOrGear = 'amp') =>
    set(
      typeof targetOrGear === 'string'
        ? { open: true, target: null, pick: null, previewGear: targetOrGear, seedAudio: seed }
        : { open: true, target: targetOrGear, pick: null, previewGear: null, seedAudio: seed },
    ),
  clearSeedAudio: () => set({ seedAudio: null }),
  closeBrowser: () =>
    set({ open: false, target: null, pick: null, previewGear: null, seedAudio: null }),
}))
