import type { AppViewId } from '../appViews'
import type { OnboardingProgress, TourId } from './types'

export const ONBOARDING_PROGRESS_KEY = 'openaxe:onboarding-progress'
export const LEGACY_ONBOARDING_KEY = 'openaxe:onboarding-dismissed'

const VALID_TOUR_IDS: ReadonlySet<string> = new Set<TourId>([
  'welcome',
  'rig',
  'grid-routing',
  'audio-io',
  'global-mixer',
  'block-details',
  'synth',
  'fm-synth',
  'looper',
  'camera-control',
  'scenes-presets',
  'tone3000',
  'midi',
  'theory',
  'tabs',
  'player',
  'visuals',
  'capture',
  'settings',
])

const VALID_VIEW_IDS: ReadonlySet<string> = new Set<AppViewId>([
  'rig',
  'theory',
  'tabs',
  'player',
  'visuals',
  'capture',
])

export function createEmptyOnboardingProgress(): OnboardingProgress {
  return {
    version: 1,
    welcomeCompleted: false,
    completedTours: {},
    seenViewHints: {},
  }
}

export function normalizeOnboardingProgress(raw: unknown): OnboardingProgress {
  const base = createEmptyOnboardingProgress()
  if (typeof raw !== 'object' || raw === null) return base
  const obj = raw as Record<string, unknown>

  base.welcomeCompleted = Boolean(obj.welcomeCompleted)

  if (typeof obj.completedTours === 'object' && obj.completedTours !== null) {
    for (const [key, value] of Object.entries(obj.completedTours as Record<string, unknown>)) {
      if (VALID_TOUR_IDS.has(key) && typeof value === 'number' && Number.isFinite(value)) {
        base.completedTours[key as TourId] = value
      }
    }
  }

  if (typeof obj.seenViewHints === 'object' && obj.seenViewHints !== null) {
    for (const [key, value] of Object.entries(obj.seenViewHints as Record<string, unknown>)) {
      if (VALID_VIEW_IDS.has(key) && typeof value === 'boolean') {
        base.seenViewHints[key as AppViewId] = value
      }
    }
  }

  if (base.completedTours.welcome !== undefined) {
    base.welcomeCompleted = true
  }

  return base
}

/**
 * Reads persisted onboarding progress from localStorage, seamlessly migrating
 * legacy `openaxe:onboarding-dismissed` if present.
 */
export function readOnboardingProgress(): OnboardingProgress {
  if (typeof localStorage === 'undefined') return createEmptyOnboardingProgress()

  const raw = localStorage.getItem(ONBOARDING_PROGRESS_KEY)
  if (raw) {
    try {
      return normalizeOnboardingProgress(JSON.parse(raw))
    } catch {
      return createEmptyOnboardingProgress()
    }
  }

  if (localStorage.getItem(LEGACY_ONBOARDING_KEY) === '1') {
    const migrated = createEmptyOnboardingProgress()
    migrated.welcomeCompleted = true
    migrated.completedTours.welcome = Date.now()
    return migrated
  }

  return createEmptyOnboardingProgress()
}

/**
 * Persists onboarding progress to localStorage and keeps the legacy
 * `openaxe:onboarding-dismissed` key in sync for backwards compatibility.
 */
export function writeOnboardingProgress(progress: OnboardingProgress): void {
  if (typeof localStorage === 'undefined') return
  const normalized = normalizeOnboardingProgress(progress)
  localStorage.setItem(ONBOARDING_PROGRESS_KEY, JSON.stringify(normalized))
  if (normalized.welcomeCompleted) {
    localStorage.setItem(LEGACY_ONBOARDING_KEY, '1')
  } else {
    localStorage.removeItem(LEGACY_ONBOARDING_KEY)
  }
}

/** Clears all onboarding progress keys from localStorage. */
export function clearOnboardingProgress(): void {
  if (typeof localStorage === 'undefined') return
  localStorage.removeItem(ONBOARDING_PROGRESS_KEY)
  localStorage.removeItem(LEGACY_ONBOARDING_KEY)
}
