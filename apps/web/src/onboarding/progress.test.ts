// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  clearOnboardingProgress,
  createEmptyOnboardingProgress,
  LEGACY_ONBOARDING_KEY,
  normalizeOnboardingProgress,
  ONBOARDING_PROGRESS_KEY,
  readOnboardingProgress,
  writeOnboardingProgress,
} from './progress'
import { useTourStore } from './tourStore'

describe('onboarding/progress', () => {
  beforeEach(() => {
    localStorage.clear()
    useTourStore.getState().reloadProgress()
  })

  afterEach(() => {
    localStorage.clear()
    useTourStore.getState().reloadProgress()
  })

  it('returns empty progress when storage is clean', () => {
    expect(readOnboardingProgress()).toEqual(createEmptyOnboardingProgress())
  })

  it('migrates legacy openaxe:onboarding-dismissed into welcomeCompleted', () => {
    localStorage.setItem(LEGACY_ONBOARDING_KEY, '1')
    const progress = readOnboardingProgress()
    expect(progress.welcomeCompleted).toBe(true)
    expect(typeof progress.completedTours.welcome).toBe('number')
  })

  it('persists structured progress and keeps legacy key synchronized', () => {
    const state = createEmptyOnboardingProgress()
    state.welcomeCompleted = true
    state.completedTours.welcome = 1000
    state.completedTours.rig = 2000
    state.seenViewHints.learn = true

    writeOnboardingProgress(state)

    expect(localStorage.getItem(LEGACY_ONBOARDING_KEY)).toBe('1')
    expect(readOnboardingProgress()).toEqual(state)

    clearOnboardingProgress()
    expect(localStorage.getItem(ONBOARDING_PROGRESS_KEY)).toBeNull()
    expect(localStorage.getItem(LEGACY_ONBOARDING_KEY)).toBeNull()
  })

  it('recovers safely from malformed JSON and filters unknown tour/view ids', () => {
    localStorage.setItem(ONBOARDING_PROGRESS_KEY, '{not-json')
    expect(readOnboardingProgress()).toEqual(createEmptyOnboardingProgress())

    const normalized = normalizeOnboardingProgress({
      version: 99,
      welcomeCompleted: false,
      completedTours: { rig: 1234, bogus: 999, midi: 'bad' },
      seenViewHints: { learn: true, fake: true, visuals: 'yes' },
    })
    expect(normalized).toEqual({
      version: 1,
      welcomeCompleted: false,
      completedTours: { rig: 1234 },
      seenViewHints: { learn: true },
    })
  })

  it('updates and resets via tourStore', () => {
    useTourStore.getState().markTourCompleted('rig')
    useTourStore.getState().markViewHintSeen('visuals')
    expect(useTourStore.getState().progress.completedTours.rig).toBeTypeOf('number')
    expect(useTourStore.getState().progress.seenViewHints.visuals).toBe(true)

    useTourStore.getState().resetProgress()
    expect(useTourStore.getState().progress).toEqual(createEmptyOnboardingProgress())
    expect(localStorage.getItem(ONBOARDING_PROGRESS_KEY)).toBeNull()
  })
})
