import { create } from 'zustand'
import type { AppViewId } from '../appViews'
import {
  clearOnboardingProgress,
  createEmptyOnboardingProgress,
  readOnboardingProgress,
  writeOnboardingProgress,
} from './progress'
import type { OnboardingProgress, TourId } from './types'

export interface TourStoreState {
  activeTourId: TourId | null
  isRunning: boolean
  progress: OnboardingProgress
  setRunning: (tourId: TourId | null) => void
  markTourCompleted: (tourId: TourId) => void
  markWelcomeDismissed: () => void
  markViewHintSeen: (viewId: AppViewId) => void
  resetProgress: () => void
  reloadProgress: () => void
}

export const useTourStore = create<TourStoreState>()((set) => ({
  activeTourId: null,
  isRunning: false,
  progress: readOnboardingProgress(),

  setRunning: (tourId) => set({ activeTourId: tourId, isRunning: tourId !== null }),

  markTourCompleted: (tourId) =>
    set((state) => {
      const next: OnboardingProgress = {
        ...state.progress,
        welcomeCompleted: state.progress.welcomeCompleted || tourId === 'welcome',
        completedTours: {
          ...state.progress.completedTours,
          [tourId]: Date.now(),
        },
      }
      writeOnboardingProgress(next)
      return { progress: next }
    }),

  markWelcomeDismissed: () =>
    set((state) => {
      if (state.progress.welcomeCompleted) return state
      const next: OnboardingProgress = {
        ...state.progress,
        welcomeCompleted: true,
      }
      writeOnboardingProgress(next)
      return { progress: next }
    }),

  markViewHintSeen: (viewId) =>
    set((state) => {
      if (state.progress.seenViewHints[viewId]) return state
      const next: OnboardingProgress = {
        ...state.progress,
        seenViewHints: {
          ...state.progress.seenViewHints,
          [viewId]: true,
        },
      }
      writeOnboardingProgress(next)
      return { progress: next }
    }),

  resetProgress: () => {
    clearOnboardingProgress()
    set({ progress: createEmptyOnboardingProgress() })
  },

  reloadProgress: () => set({ progress: readOnboardingProgress() }),
}))
