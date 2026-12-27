// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Config, Driver } from 'driver.js'
import { setTourRuntimeContext } from './tourContext'
import { startTour, stopActiveTour } from './tourEngine'
import { useTourStore } from './tourStore'
import { useSettingsStore } from '../state/settingsStore'
import { useGlobalMixerStore } from '../state/globalMixerStore'
import { useMidiManager } from '../state/midiManager'

function createMockDriver() {
  let capturedConfig: Config | undefined
  let active = false
  let currentIndex = 0

  const mockDriver: Driver = {
    isActive: () => active,
    refresh: vi.fn(),
    drive: vi.fn((index = 0) => {
      active = true
      currentIndex = index
    }),
    setConfig: vi.fn((cfg) => {
      capturedConfig = cfg
    }),
    setSteps: vi.fn(),
    getConfig: () => capturedConfig ?? {},
    getState: () => ({ activeIndex: currentIndex }),
    getActiveIndex: () => currentIndex,
    isFirstStep: () => currentIndex === 0,
    isLastStep: () => currentIndex >= (capturedConfig?.steps?.length ?? 1) - 1,
    getActiveStep: () => capturedConfig?.steps?.[currentIndex],
    getActiveElement: () => undefined,
    getPreviousElement: () => undefined,
    getPreviousStep: () => undefined,
    getNextStep: () => undefined,
    moveNext: vi.fn(() => {
      currentIndex += 1
    }),
    movePrevious: vi.fn(() => {
      currentIndex = Math.max(0, currentIndex - 1)
    }),
    moveTo: vi.fn((idx) => {
      currentIndex = idx
    }),
    hasNextStep: () => currentIndex < (capturedConfig?.steps?.length ?? 1) - 1,
    hasPreviousStep: () => currentIndex > 0,
    highlight: vi.fn(),
    updatePopover: vi.fn(),
    advance: vi.fn(),
    nudge: vi.fn(),
    destroy: vi.fn(() => {
      if (!active) return
      active = false
      capturedConfig?.onDestroyed?.(undefined, capturedConfig.steps?.[currentIndex] ?? {}, {
        config: capturedConfig ?? {},
        state: { activeIndex: currentIndex },
        driver: mockDriver,
        index: currentIndex,
        reason: 'api',
      })
    }),
  }

  return {
    factory: (cfg?: Config) => {
      capturedConfig = cfg
      return mockDriver
    },
    driver: mockDriver,
    getConfig: () => capturedConfig,
  }
}

describe('onboarding/tourEngine', () => {
  beforeEach(() => {
    localStorage.clear()
    useTourStore.getState().reloadProgress()
    useSettingsStore.getState().closeSettings()
    useMidiManager.getState().closeManager()
    document.body.innerHTML = `
      <div data-tour="scene-bar"></div>
      <div data-tour="rail-input"></div>
      <div data-tour="signal-grid"></div>
      <div data-tour="block-palette"></div>
      <div data-tour="rail-output"></div>
      <div data-tour="settings-audio"></div>
      <div data-tour="settings-quality"></div>
      <div data-tour="settings-backup"></div>
    `
    setTourRuntimeContext({
      activeView: 'rig',
      selectView: vi.fn(),
      isMobile: false,
      isPluginShell: false,
      showMedia: true,
    })
  })

  afterEach(() => {
    stopActiveTour('api')
    setTourRuntimeContext(null)
    useSettingsStore.getState().closeSettings()
    useMidiManager.getState().closeManager()
  })

  it('tracks tour running state and marks completion on final step', async () => {
    const mock = createMockDriver()
    const started = await startTour('rig', { driverFactory: mock.factory })

    expect(started).toBe(true)
    expect(useTourStore.getState().isRunning).toBe(true)
    expect(useTourStore.getState().activeTourId).toBe('rig')

    const steps = mock.getConfig()?.steps ?? []
    expect(steps.length).toBeGreaterThan(0)
    const lastIdx = steps.length - 1
    steps[lastIdx]!.popover?.onNextClick?.(undefined, steps[lastIdx]!, {
      config: mock.getConfig() ?? {},
      state: {},
      driver: mock.driver,
      index: lastIdx,
    })

    expect(useTourStore.getState().isRunning).toBe(false)
    expect(useTourStore.getState().progress.completedTours.rig).toBeTypeOf('number')
  })

  it('intercepts Escape in capture phase so underlying dialogs stay open', async () => {
    // Open Settings before starting the Settings tour (simulates in-dialog ? trigger).
    useSettingsStore.getState().openSettings()
    const bubbleEscapeSpy = vi.fn()
    window.addEventListener('keydown', bubbleEscapeSpy)

    const mock = createMockDriver()
    await startTour('settings', { driverFactory: mock.factory })
    expect(useTourStore.getState().isRunning).toBe(true)

    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', cancelable: true }))

    expect(bubbleEscapeSpy).not.toHaveBeenCalled()
    expect(useTourStore.getState().isRunning).toBe(false)
    // Because Settings was already open before the tour started, it remains open.
    expect(useSettingsStore.getState().open).toBe(true)

    window.removeEventListener('keydown', bubbleEscapeSpy)
  })

  it('closes dialogs that the tour itself opened when destroyed', async () => {
    expect(useSettingsStore.getState().open).toBe(false)
    const mock = createMockDriver()
    await startTour('settings', { driverFactory: mock.factory })

    expect(useSettingsStore.getState().open).toBe(true)

    stopActiveTour('close')
    expect(useSettingsStore.getState().open).toBe(false)
    expect(useTourStore.getState().isRunning).toBe(false)
  })

  it('opens the Global Mixer for its tour and closes it afterwards', async () => {
    useGlobalMixerStore.getState().close()
    const { factory } = createMockDriver()
    await startTour('global-mixer', { driverFactory: factory })
    expect(useGlobalMixerStore.getState().isOpen).toBe(true)
    stopActiveTour()
    expect(useGlobalMixerStore.getState().isOpen).toBe(false)
  })

  it('ignores elements inside inert view panes and falls back cleanly', async () => {
    document.body.innerHTML = `
      <div inert aria-hidden="true">
        <div data-tour="block-card" id="hidden-card"></div>
      </div>
      <div data-tour="block-inspector" id="visible-inspector"></div>
      <div data-tour="scene-bar"></div>
      <div data-tour="rail-input"></div>
      <div data-tour="signal-grid"></div>
      <div data-tour="block-palette"></div>
      <div data-tour="rail-output"></div>
    `
    const mock = createMockDriver()
    await startTour('rig', { driverFactory: mock.factory })

    const cardStep = mock
      .getConfig()
      ?.steps?.find((s) => s.popover?.title === 'Block Controls & Inspector')
    expect(cardStep).toBeDefined()
    const resolved =
      typeof cardStep?.element === 'function' ? cardStep.element() : cardStep?.element
    expect((resolved as Element | undefined)?.id).toBe('visible-inspector')
  })
})
