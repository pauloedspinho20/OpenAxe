import { create } from 'zustand'
import { persist } from 'zustand/middleware'
import { isDIRecordingId } from '../diRecordings'
import { DEFAULT_DI_SAMPLE_ID, getDISample } from '../diSamples'

interface DIAuditionState {
  /** A bundled sample or a recording. */
  selectedId: string
}

interface DIAuditionActions {
  setSelectedId: (id: string) => void
}

type DIAuditionStore = DIAuditionState & DIAuditionActions

export const useDIAuditionStore = create<DIAuditionStore>()(
  persist(
    (set) => ({
      selectedId: DEFAULT_DI_SAMPLE_ID,
      setSelectedId: (selectedId) => set({ selectedId }),
    }),
    {
      name: 'openaxe-di-audition',
      partialize: (s) => ({ selectedId: s.selectedId }),
      // The saved sample may have been removed since. refreshDIRecordings checks a recording.
      merge: (saved, initial) => {
        const id = (saved as Partial<DIAuditionState> | undefined)?.selectedId
        const known = typeof id === 'string' && (getDISample(id) || isDIRecordingId(id))
        return known ? { ...initial, selectedId: id } : initial
      },
    },
  ),
)
