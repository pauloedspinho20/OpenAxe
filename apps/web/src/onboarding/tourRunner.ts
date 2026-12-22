import { driver, type Config, type DestroyReason, type DriveStep, type Driver } from 'driver.js'
import './driverTheme.css'
import type { AppViewId } from '../appViews'
import {
  focusVisiblePopoverButton,
  syncPopoverHardwareButtons,
  unmountPopoverButtons,
} from './driverPopoverButtons'
import { useGlobalMixerStore } from '../state/globalMixerStore'
import { useMidiManager } from '../state/midiManager'
import { usePresetManager } from '../state/presetManager'
import { useSceneManager } from '../state/sceneManager'
import { useSettingsStore } from '../state/settingsStore'
import { useTone3000Browser } from '../tone3000/browserStore'
import { getTourDefinition } from './tourCatalog'
import { useTourStore } from './tourStore'
import type { TourDialogKind, TourHelpers, TourId, TourRuntimeContext, TourStepSpec } from './types'

type DriverFactory = (config?: Config) => Driver

let runtimeContext: TourRuntimeContext | null = null
let activeDriver: Driver | null = null
let activeTourId: TourId | null = null
let activeRunToken = 0
let navBusy = false
let escapeListener: ((e: KeyboardEvent) => void) | null = null
const openedDialogs = new Set<TourDialogKind>()

function isElementVisibleInActiveDom(el: Element | null): el is Element {
  if (!el) return false
  if (el.closest('[inert]') || el.closest('[aria-hidden="true"]')) return false
  if (typeof window !== 'undefined' && typeof window.getComputedStyle === 'function') {
    if (window.getComputedStyle(el).display === 'none') return false
  }
  return true
}

export function queryActiveElement(selector: string): Element | null {
  if (typeof document === 'undefined') return null
  const matches = document.querySelectorAll(selector)
  for (const el of matches) {
    if (isElementVisibleInActiveDom(el)) return el
  }
  return null
}

function resolveStepElement(step: TourStepSpec): Element | undefined {
  const resolveTarget = (target: TourStepSpec['element']): Element | null => {
    if (!target) return null
    if (typeof target === 'string') return queryActiveElement(target)
    const el = target()
    return isElementVisibleInActiveDom(el) ? el : null
  }

  const primary = resolveTarget(step.element)
  if (primary) return primary
  const fallback = resolveTarget(step.fallbackElement)
  return fallback ?? undefined
}

export function waitForElement(selector: string, timeoutMs = 1500): Promise<Element | null> {
  const existing = queryActiveElement(selector)
  if (existing) return Promise.resolve(existing)
  if (typeof document === 'undefined' || typeof MutationObserver === 'undefined') {
    return Promise.resolve(null)
  }

  return new Promise((resolve) => {
    let settled = false
    let rafId = 0
    const finish = (el: Element | null) => {
      if (settled) return
      settled = true
      observer.disconnect()
      window.clearTimeout(timerId)
      if (rafId) cancelAnimationFrame(rafId)
      resolve(el)
    }

    const check = () => {
      const found = queryActiveElement(selector)
      if (found) finish(found)
    }

    const observer = new MutationObserver(() => {
      check()
    })
    observer.observe(document.body, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ['inert', 'aria-hidden', 'style', 'class'],
    })

    const tickRaf = () => {
      if (settled) return
      check()
      if (!settled) rafId = requestAnimationFrame(tickRaf)
    }
    rafId = requestAnimationFrame(tickRaf)

    const timerId = window.setTimeout(() => finish(queryActiveElement(selector)), timeoutMs)
  })
}

function nextFrame(): Promise<void> {
  if (typeof requestAnimationFrame === 'undefined') return Promise.resolve()
  return new Promise((resolve) => requestAnimationFrame(() => resolve()))
}

function closeTrackedDialogs(): void {
  for (const dialog of openedDialogs) {
    switch (dialog) {
      case 'tone3000':
        useTone3000Browser.getState().closeBrowser()
        break
      case 'presets':
        usePresetManager.getState().closeManager()
        break
      case 'scenes':
        useSceneManager.getState().closeManager()
        break
      case 'midi':
        useMidiManager.getState().closeManager()
        break
      case 'settings':
        useSettingsStore.getState().closeSettings()
        break
      case 'global-mixer':
        useGlobalMixerStore.getState().close()
        break
    }
  }
  openedDialogs.clear()
}

function removeEscapeGuard(): void {
  if (escapeListener && typeof window !== 'undefined') {
    window.removeEventListener('keydown', escapeListener, true)
  }
  escapeListener = null
}

function attachEscapeGuard(token: number): void {
  removeEscapeGuard()
  if (typeof window === 'undefined') return
  escapeListener = (e: KeyboardEvent) => {
    if (e.key !== 'Escape') return
    if (token !== activeRunToken || !activeDriver) return
    e.preventDefault()
    e.stopImmediatePropagation()
    stopActiveTour('escape')
  }
  window.addEventListener('keydown', escapeListener, true)
}

function prefersReducedMotion(): boolean {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return false
  return window.matchMedia('(prefers-reduced-motion: reduce)').matches
}

export function setTourRuntimeContext(ctx: TourRuntimeContext | null): void {
  runtimeContext = ctx
}

export function stopActiveTour(_reason: DestroyReason = 'api'): void {
  const current = activeDriver
  activeDriver = null
  removeEscapeGuard()
  unmountPopoverButtons()
  if (current) {
    try {
      if (current.isActive()) current.destroy()
    } catch {
      // Defensive: driver instance may already be torn down
    }
  }
}

export async function startTour(
  tourId: TourId,
  options?: { driverFactory?: DriverFactory },
): Promise<boolean> {
  const ctx = runtimeContext
  if (!ctx) return false

  const def = getTourDefinition(tourId)
  if (!def) return false
  if (def.available && !def.available(ctx)) return false

  if (activeDriver) {
    stopActiveTour('replaced')
  }

  const runToken = ++activeRunToken
  activeTourId = tourId
  navBusy = false
  openedDialogs.clear()

  const helpers: TourHelpers = {
    ensureView: async (viewId: AppViewId) => {
      if (ctx.activeView !== viewId) {
        ctx.selectView(viewId)
      }
      await nextFrame()
      await nextFrame()
    },
    ensureDialog: async (dialog: TourDialogKind) => {
      switch (dialog) {
        case 'tone3000': {
          const state = useTone3000Browser.getState()
          if (!state.open) {
            state.openPreview('amp')
            openedDialogs.add('tone3000')
          }
          break
        }
        case 'presets': {
          const state = usePresetManager.getState()
          if (!state.open) {
            state.openManager()
            openedDialogs.add('presets')
          }
          break
        }
        case 'scenes': {
          const state = useSceneManager.getState()
          if (!state.open) {
            state.openManager()
            openedDialogs.add('scenes')
          }
          break
        }
        case 'midi': {
          const state = useMidiManager.getState()
          if (!state.open) {
            state.openManager()
            openedDialogs.add('midi')
          }
          break
        }
        case 'settings': {
          const state = useSettingsStore.getState()
          if (!state.open) {
            state.openSettings()
            openedDialogs.add('settings')
          }
          break
        }
        case 'global-mixer': {
          const state = useGlobalMixerStore.getState()
          if (!state.isOpen) {
            state.open()
            openedDialogs.add('global-mixer')
          }
          break
        }
      }
      await nextFrame()
    },
    waitForElement,
  }

  const rawSteps = def.buildSteps(ctx)
  const steps = rawSteps.filter((step) => {
    if (!step.skipIfMissing || step.beforeEnter || step.waitForSelector) return true
    return resolveStepElement(step) !== undefined
  })

  if (steps.length === 0) {
    activeTourId = null
    return false
  }

  const prepareStep = async (step: TourStepSpec | undefined) => {
    if (!step) return
    if (step.beforeEnter) {
      await step.beforeEnter(helpers, ctx)
    }
    if (step.waitForSelector) {
      await waitForElement(step.waitForSelector, 2000)
    } else if (typeof step.element === 'string') {
      await waitForElement(step.element, 600)
    }
  }

  useTourStore.getState().setRunning(tourId)
  attachEscapeGuard(runToken)

  await prepareStep(steps[0])
  if (runToken !== activeRunToken) {
    closeTrackedDialogs()
    removeEscapeGuard()
    return false
  }

  const factory = options?.driverFactory ?? driver
  let finished = false

  const driveSteps: DriveStep[] = steps.map((spec, idx) => ({
    ...(spec.element || spec.fallbackElement
      ? { element: () => resolveStepElement(spec) as Element }
      : {}),
    popover: {
      title: spec.title,
      description: spec.description,
      ...(spec.side ? { side: spec.side } : {}),
      ...(spec.align ? { align: spec.align } : {}),
      onNextClick: (_el, _step, opts) => {
        if (navBusy) return
        if (idx >= steps.length - 1) {
          finished = true
          opts.driver.destroy()
          return
        }
        const nextSpec = steps[idx + 1]
        if (!nextSpec?.beforeEnter && !nextSpec?.waitForSelector) {
          opts.driver.moveNext()
          return
        }
        navBusy = true
        void prepareStep(nextSpec)
          .catch(() => {})
          .finally(() => {
            navBusy = false
            if (runToken === activeRunToken && activeDriver === opts.driver) {
              opts.driver.moveNext()
            }
          })
      },
      onPrevClick: (_el, _step, opts) => {
        if (navBusy || idx <= 0) return
        const prevSpec = steps[idx - 1]
        if (!prevSpec?.beforeEnter && !prevSpec?.waitForSelector) {
          opts.driver.movePrevious()
          return
        }
        navBusy = true
        void prepareStep(prevSpec)
          .catch(() => {})
          .finally(() => {
            navBusy = false
            if (runToken === activeRunToken && activeDriver === opts.driver) {
              opts.driver.movePrevious()
            }
          })
      },
    },
  }))

  let driverObj: Driver
  driverObj = factory({
    animate: !prefersReducedMotion(),
    showProgress: true,
    allowClose: true,
    allowKeyboardControl: true,
    stagePadding: 8,
    stageRadius: 8,
    popoverClass: 'openaxe-driver-popover',
    nextBtnText: 'Next',
    prevBtnText: 'Back',
    doneBtnText: 'Done',
    steps: driveSteps,
    onPopoverRender: (popover) => {
      syncPopoverHardwareButtons(popover)
      queueMicrotask(() => focusVisiblePopoverButton(popover))
    },
    onPopoverPositioned: (popover) => {
      syncPopoverHardwareButtons(popover)
    },
    onDoneClick: (_el, _step, opts) => {
      finished = true
      opts.driver.destroy()
    },
    onDestroyed: (_el, _step, opts) => {
      if (runToken !== activeRunToken) return
      activeDriver = null
      const completedTourId = activeTourId
      activeTourId = null
      navBusy = false
      removeEscapeGuard()
      unmountPopoverButtons()
      closeTrackedDialogs()

      const store = useTourStore.getState()
      if (completedTourId) {
        if (finished || opts.reason === 'done') {
          store.markTourCompleted(completedTourId)
        } else if (completedTourId === 'welcome') {
          store.markWelcomeDismissed()
        }
      }
      store.setRunning(null)
    },
  })

  activeDriver = driverObj
  driverObj.drive(0)
  return true
}
