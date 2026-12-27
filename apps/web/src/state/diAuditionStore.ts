import { create } from 'zustand'
import { persist } from 'zustand/middleware'
import { DEFAULT_DI_SAMPLE_ID, getDISample, type DISampleId } from '../diSamples'

interface DIAuditionState {
  selectedId: DISampleId
}

interface DIAuditionActions {
  setSelectedId: (id: DISampleId) => void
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
      // The saved sample may have been removed since.
      merge: (saved, initial) => {
        const id = (saved as Partial<DIAuditionState> | undefined)?.selectedId
        return { ...initial, selectedId: getDISample(id ?? '')?.id ?? initial.selectedId }
      },
    },
  ),
)
