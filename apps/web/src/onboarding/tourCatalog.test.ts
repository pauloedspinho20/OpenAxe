// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest'
import {
  getAvailableTours,
  getContextualTourForView,
  getTourDefinition,
  TOUR_CATALOG,
} from './tourCatalog'
import type { TourHelpers, TourRuntimeContext } from './types'
import { useSettingsStore } from '../state/settingsStore'

function makeCtx(overrides: Partial<TourRuntimeContext> = {}): TourRuntimeContext {
  return {
    activeView: 'rig',
    selectView: vi.fn(),
    isMobile: false,
    isPluginShell: false,
    showMedia: true,
    ...overrides,
  }
}

describe('onboarding/tourCatalog', () => {
  it('defines all 18 tours and resolves contextual view ids', () => {
    expect(TOUR_CATALOG.map((t) => t.id)).toEqual([
      'welcome',
      'rig',
      'theory',
      'tabs',
      'player',
      'visuals',
      'capture',
      'grid-routing',
      'audio-io',
      'global-mixer',
      'block-details',
      'synth',
      'looper',
      'camera-control',
      'scenes-presets',
      'tone3000',
      'midi',
      'settings',
    ])
    expect(getContextualTourForView('rig')).toBe('rig')
    expect(getContextualTourForView('theory')).toBe('theory')
    expect(getContextualTourForView('tabs')).toBe('tabs')
    expect(getContextualTourForView('player')).toBe('player')
    expect(getContextualTourForView('visuals')).toBe('visuals')
    expect(getContextualTourForView('capture')).toBe('capture')
  })

  it('omits media and camera tours when unavailable (plugin shell)', () => {
    const tours = getAvailableTours(makeCtx({ isPluginShell: true, showMedia: false }))
    expect(tours.some((t) => t.id === 'theory')).toBe(false)
    expect(tours.some((t) => t.id === 'tabs')).toBe(false)
    expect(tours.some((t) => t.id === 'player')).toBe(false)
    expect(tours.some((t) => t.id === 'camera-control')).toBe(false)
    expect(tours.some((t) => t.id === 'global-mixer')).toBe(false)
    expect(tours.some((t) => t.id === 'rig')).toBe(true)
    expect(tours.some((t) => t.id === 'visuals')).toBe(true)
    expect(tours.some((t) => t.id === 'capture')).toBe(true)
  })

  it('only points the plugin at controls it has', () => {
    const ctx = makeCtx({ isPluginShell: true, showMedia: false })
    const text = getAvailableTours(ctx)
      .filter((t) => t.id === 'welcome' || t.id === 'audio-io')
      .flatMap((t) => t.buildSteps(ctx))
      .filter((s) => !s.skipIfMissing)
      .map((s) => `${s.title} ${s.description}`)
      .join(' ')
    expect(text).not.toMatch(/Global Mixer|4 inputs|4 outputs/)
  })

  it('adapts welcome and rig steps for mobile vs desktop', () => {
    const desktopWelcome = getTourDefinition('welcome')!.buildSteps(makeCtx({ isMobile: false }))
    const mobileWelcome = getTourDefinition('welcome')!.buildSteps(makeCtx({ isMobile: true }))

    expect(desktopWelcome.some((s) => s.element === '[data-tour="block-palette"]')).toBe(true)
    expect(desktopWelcome.some((s) => s.element === '[data-tour="nav-views"]')).toBe(true)

    expect(mobileWelcome.some((s) => s.element === '[data-tour="block-palette"]')).toBe(false)
    expect(mobileWelcome.some((s) => s.element === '[data-tour="mobile-tabbar"]')).toBe(true)
  })

  it('provides non-empty titles and descriptions for every step of every tour', () => {
    const ctx = makeCtx()
    for (const def of TOUR_CATALOG) {
      const steps = def.buildSteps(ctx)
      expect(steps.length).toBeGreaterThan(0)
      for (const step of steps) {
        expect(step.title.trim().length).toBeGreaterThan(0)
        expect(step.description.trim().length).toBeGreaterThan(0)
      }
    }
  })

  it('opens Settings on the tab each Settings tour step points at', async () => {
    const steps = getTourDefinition('settings')!.buildSteps(makeCtx())
    const helpers: TourHelpers = {
      ensureView: vi.fn().mockResolvedValue(undefined),
      ensureDialog: vi.fn().mockResolvedValue(undefined),
      closeDialog: vi.fn().mockResolvedValue(undefined),
      waitForElement: vi.fn().mockResolvedValue(null),
    } as unknown as TourHelpers
    const tabs: string[] = []
    for (const step of steps) {
      useSettingsStore.setState({ settingsTab: 'tone3000' })
      await step.beforeEnter?.(helpers, makeCtx())
      tabs.push(useSettingsStore.getState().settingsTab)
    }
    expect(tabs).toEqual([
      'audio',
      'audio',
      'audio',
      'sound',
      'midi',
      'camera',
      'general',
      'tone3000',
      'storage',
    ])
    expect(helpers.ensureDialog).toHaveBeenCalledWith('settings')
  })
})
