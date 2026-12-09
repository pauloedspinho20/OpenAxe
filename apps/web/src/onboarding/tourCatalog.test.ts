// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest'
import {
  getAvailableTours,
  getContextualTourForView,
  getTourDefinition,
  TOUR_CATALOG,
} from './tourCatalog'
import type { TourRuntimeContext } from './types'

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
  it('defines all 11 tours and resolves contextual view ids', () => {
    expect(TOUR_CATALOG.map((t) => t.id)).toEqual([
      'welcome',
      'rig',
      'theory',
      'tabs',
      'player',
      'visuals',
      'grid-routing',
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
  })

  it('omits media tours when media center is unavailable (plugin shell)', () => {
    const tours = getAvailableTours(makeCtx({ isPluginShell: true, showMedia: false }))
    expect(tours.some((t) => t.id === 'theory')).toBe(false)
    expect(tours.some((t) => t.id === 'tabs')).toBe(false)
    expect(tours.some((t) => t.id === 'player')).toBe(false)
    expect(tours.some((t) => t.id === 'rig')).toBe(true)
    expect(tours.some((t) => t.id === 'visuals')).toBe(true)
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
})
