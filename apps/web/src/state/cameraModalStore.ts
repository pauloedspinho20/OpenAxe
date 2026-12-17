import { create } from 'zustand'

interface CameraModalState {
  open: boolean
  openSetup: () => void
  closeSetup: () => void
}

export const useCameraModal = create<CameraModalState>()((set) => ({
  open: false,
  openSetup: () => set({ open: true }),
  closeSetup: () => set({ open: false }),
}))
