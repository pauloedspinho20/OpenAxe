import { useEffect, useRef } from 'react'
import { toast } from '@openaxe/ui'
import type { AppViewId } from '../appViews'
import { getShellKind } from '../native/openaxe'
import { setTourRuntimeContext } from './tourContext'
import { startTour, stopActiveTour } from './tourRunner'
import { useTourStore } from './tourStore'

export interface UseOnboardingControllerOptions {
  activeView: AppViewId
  selectView: (id: AppViewId) => void
  isReady: boolean
  setupStatus: 'boot' | 'pending' | 'done'
  isMobile: boolean
  showMedia: boolean
}

const FIRST_RUN_DELAY_MS = 250

const VIEW_HINT_COPY: Record<
  'theory' | 'tabs' | 'player' | 'visuals' | 'capture',
  { title: string; description: string }
> = {
  theory: {
    title: 'Welcome to THEORY',
    description:
      'Explore scales, chords, progressions, and ear training, and send exercises straight to Tabs.',
  },
  tabs: {
    title: 'Welcome to TABS',
    description: 'Practice Guitar Pro, MusicXML, AlphaTex, and MIDI tabs with synced ToneLink.',
  },
  player: {
    title: 'Welcome to PLAYER',
    description: 'Practice backing tracks with pitch-preserving speed, transpose, and A-B loops.',
  },
  visuals: {
    title: 'Welcome to VISUALS',
    description: 'Audio-reactive 3D scenes driven live by your guitar and rig.',
  },
  capture: {
    title: 'Welcome to CAPTURE',
    description: 'Capture real amps or WAV pairs, align them, and train .nam models locally.',
  },
}

/**
 * Coordinates Driver.js tours with app lifecycle:
 *  - registers the live view-switching & viewport context for tourRunner,
 *  - auto-starts the welcome walkthrough once on first run (web & desktop only),
 *  - surfaces a one-time, non-blocking toast offering a tour on first visit to THEORY, TABS, PLAYER, or VISUALS.
 */
export function useOnboardingController({
  activeView,
  selectView,
  isReady,
  setupStatus,
  isMobile,
  showMedia,
}: UseOnboardingControllerOptions): void {
  const isPluginShell = getShellKind() === 'plugin'
  const isRunning = useTourStore((s) => s.isRunning)
  const welcomeCompleted = useTourStore((s) => s.progress.welcomeCompleted)
  const autoLaunchedRef = useRef(false)
  const sessionHintedRef = useRef<Set<AppViewId>>(new Set())
  const selectViewRef = useRef(selectView)
  selectViewRef.current = selectView

  useEffect(() => {
    setTourRuntimeContext({
      activeView,
      selectView: (id) => selectViewRef.current(id),
      isMobile,
      isPluginShell,
      showMedia,
    })
  }, [activeView, isMobile, isPluginShell, showMedia])

  useEffect(() => {
    return () => {
      stopActiveTour()
      setTourRuntimeContext(null)
    }
  }, [])

  // Auto-launch the first-run walkthrough once audio is ready and FactorySetupDialog has finished.
  useEffect(() => {
    if (autoLaunchedRef.current) return
    if (!isReady || setupStatus !== 'done' || isPluginShell || welcomeCompleted) return
    autoLaunchedRef.current = true
    const timer = window.setTimeout(() => {
      if (
        !useTourStore.getState().isRunning &&
        !useTourStore.getState().progress.welcomeCompleted
      ) {
        void startTour('welcome')
      }
    }, FIRST_RUN_DELAY_MS)
    return () => window.clearTimeout(timer)
  }, [isReady, setupStatus, isPluginShell, welcomeCompleted])

  // Offer a non-blocking contextual tour toast on the first visit to THEORY, TABS, PLAYER, VISUALS, or CAPTURE.
  useEffect(() => {
    if (!isReady || setupStatus !== 'done' || isPluginShell || isRunning) return
    if (
      activeView !== 'theory' &&
      activeView !== 'tabs' &&
      activeView !== 'player' &&
      activeView !== 'visuals' &&
      activeView !== 'capture'
    )
      return
    if (sessionHintedRef.current.has(activeView)) return
    sessionHintedRef.current.add(activeView)

    const store = useTourStore.getState()
    if (store.progress.seenViewHints[activeView]) return
    store.markViewHintSeen(activeView)
    if (store.progress.completedTours[activeView]) return

    const copy = VIEW_HINT_COPY[activeView]
    toast.info(copy.title, {
      description: copy.description,
      duration: 7000,
      action: {
        label: 'Take tour',
        onClick: () => {
          void startTour(activeView)
        },
      },
    })
  }, [activeView, isReady, setupStatus, isPluginShell, isRunning])
}
