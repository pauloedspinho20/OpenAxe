import { Suspense, lazy, useEffect, useRef, useState } from 'react'
import { GridEditor } from './components/grid/GridEditor/GridEditor'
import { CameraControl } from './components/motion/CameraControl'
import { CameraWindow } from './components/motion/CameraWindow'
import { GestureIndicator } from './components/motion/GestureIndicator'
import { CameraParamModal } from './components/motion/CameraParamModal'
import { RigBar } from './components/presets/RigBar/RigBar'
import { onDemand } from './components/global/OnDemand/onDemand'
import { PowerGate } from './components/global/PowerGate/PowerGate'
import { HelpMenu, HelpSheet } from './components/global/HelpMenu/HelpMenu'
import { preloadTours } from './onboarding/tourRunner'
import { useOnboardingController } from './onboarding/useOnboardingController'
import { useTourStore } from './onboarding/tourStore'
import { TempoControl } from './components/global/TempoControl/TempoControl'
import {
  ButtonGroup,
  CaptureIcon,
  DotsHorizontalIcon,
  HardwareButton,
  MidiIcon,
  MixerIcon,
  PlayerIcon,
  PowerIcon,
  RedoIcon,
  RigIcon,
  TabsIcon,
  TheoryIcon,
  VisualsIcon,
  SettingsIcon,
  Toaster,
  UndoIcon,
  Wordmark,
} from '@openaxe/ui'
import pkg from '../package.json'
import { useAudioEngine } from './hooks/useAudioEngine'
import { useAudioIO } from './hooks/useAudioIO'
import { useMidiEngine } from './hooks/useMidiEngine'
import { useSceneEngine } from './hooks/useSceneEngine'
import { useSceneHotkeys } from './hooks/useSceneHotkeys'
import { useUnsavedChangesUnloadGuard } from './hooks/useUnsavedChangesUnloadGuard'
import { useUndoRedoHotkeys } from './hooks/useUndoRedoHotkeys'
import { useAppShortcuts } from './shortcuts/useAppShortcuts'
import { useRegisterViewHistory } from './hooks/useRegisterViewHistory'
import { useTheme } from './hooks/useTheme'
import { setHistoryTarget, useHistoryStore } from './state/historyStore'
import { useViewHistoryStore } from './state/viewHistoryStore'
import { useTone3000Target } from './hooks/useTone3000Target'
import { handleTone3000CallbackOnLoad } from './tone3000/authStore'
import { useTone3000Browser } from './tone3000/browserStore'
import { isAuthPopup } from './tone3000/client'
import { Tone3000Library } from './tone3000/library'
import { bootstrapFactorySetup } from './factory/factorySetup'
import { useIOStore } from './state/ioStore'
import { useSettingsStore } from './state/settingsStore'
import { useMidiManager } from './state/midiManager'
import { usePresetManager } from './state/presetManager'
import { restoreStashedRig, useAiRigStore } from './ai/aiStore'
import { useMidiStore } from './state/midiStore'
import { useEngineVersion } from './state/engineVersion'
import { useTempoSync } from './hooks/useTempoSync'
import { useMetronome } from './hooks/useMetronome'
import { useGlobalMixerSync } from './hooks/useGlobalMixerSync'
import { useCaptureOversamplingSync } from './hooks/useCaptureOversampling'
import { hasGlobalMixerAlert, useGlobalMixerStore } from './state/globalMixerStore'
import { useIsMobile, useIsPhone } from './hooks/useViewport'
import { ViewActiveContext } from './hooks/viewActive'
import { isEditableTarget } from './hooks/useSceneHotkeys'
import { useUpdateCheck } from './hooks/useUpdateCheck'
import { LANDING_DOWNLOAD_URL } from './config/landing'
import { MobileTabBar } from './components/global/MobileTabBar/MobileTabBar'
import { MobileToolsSheet } from './components/global/MobileToolsSheet/MobileToolsSheet'

import { getShellKind } from '@/native/openaxe'
import { APP_VIEWS, type AppViewId } from './appViews'
import styles from './App.module.css'
import { useMediaShortcuts } from './media/useMediaShortcuts'
import { useMediaTransport } from './media/useMediaTransport'
import { useMediaStore, type AnalyserLike } from './media/mediaStore'
import { useCaptureActivity } from './capture/captureActivity'
import { isMediaView, type MediaViewId } from './media/mediaViews'
import { takeSharedTheory } from './media/theory/shareLink'

const MediaCenter = onDemand('This view', () =>
  import('./media/MediaCenter').then((m) => m.MediaCenter),
)
const Tone3000Browser = onDemand('The Tone3000 browser', () =>
  import('./components/Tone3000Browser/Tone3000Browser').then((m) => m.Tone3000Browser),
)
const PresetManager = onDemand('The preset manager', () =>
  import('./components/presets/PresetManager/PresetManager').then((m) => m.PresetManager),
)
const AiRigDialog = onDemand('The AI rig builder', () =>
  import('./components/presets/AiRigDialog/AiRigDialog').then((m) => m.AiRigDialog),
)
const MidiManager = onDemand('The MIDI manager', () =>
  import('./components/midi/MidiManager/MidiManager').then((m) => m.MidiManager),
)
const SettingsDialog = onDemand('Settings', () =>
  import('./components/global/SettingsDialog/SettingsDialog').then((m) => m.SettingsDialog),
)
const GlobalMixerDialog = onDemand('The Global Mixer', () =>
  import('./components/global/GlobalMixerDialog/GlobalMixerDialog').then(
    (m) => m.GlobalMixerDialog,
  ),
)
const FactorySetupDialog = onDemand('The first-run setup', () =>
  import('./components/global/FactorySetupDialog/FactorySetupDialog').then(
    (m) => m.FactorySetupDialog,
  ),
)
const AboutDialog = onDemand('About', () =>
  import('./components/global/AboutDialog/AboutDialog').then((m) => m.AboutDialog),
)
/** How long after power-on the dialogs' code is fetched, so that they then open at once. */
const DIALOG_PRELOAD_MS = 2000

// three.js + the scenes load only once VISUALS is first opened.
const VisualsView = lazy(() =>
  import('./visuals/VisualsView').then((m) => ({ default: m.VisualsView })),
)
const CaptureView = lazy(() =>
  import('./capture/CaptureView').then((m) => ({ default: m.CaptureView })),
)
const MediaStudioOverlay = import.meta.env.DEV
  ? lazy(() =>
      import('./dev/mediaStudio/MediaStudioOverlay').then((m) => ({
        default: m.MediaStudioOverlay,
      })),
    )
  : null

const VIEW_ICONS: Record<AppViewId, typeof RigIcon> = {
  rig: RigIcon,
  theory: TheoryIcon,
  tabs: TabsIcon,
  player: PlayerIcon,
  visuals: VisualsIcon,
  capture: CaptureIcon,
}

function App() {
  const engine = useAudioEngine()
  const { theme, setTheme } = useTheme()
  const isReady = engine.status === 'ready'
  // In a plugin the host owns the transport: the DAW is already running audio
  // and calling ProcessBlock whether or not the editor is open, and closing the
  // editor tears down the webview, so the React app remounts from scratch the
  // next time the user opens it. Without this the plugin came back sitting
  // behind a power gate every single time, as if it had been switched off
  // (issue #300 E1). The C++ graph never stopped; only this UI's view of it
  // did. powerOn is idempotent (it returns early when already starting or
  // ready), so the effect is safe to re-run.
  const isPluginShell = getShellKind() === 'plugin'
  const engineStatus = engine.status
  const enginePowerOn = engine.powerOn
  useEffect(() => {
    if (!isPluginShell) return
    if (engineStatus === 'off') void enginePowerOn()
  }, [isPluginShell, engineStatus, enginePowerOn])
  const [setupStatus, setSetupStatus] = useState<'boot' | 'pending' | 'done'>('boot')
  const browser = useTone3000Browser()
  const micError = useIOStore((s) => s.micError)
  const latencyHint = useIOStore((s) => s.latencyHint)
  const setLatencyHint = useIOStore((s) => s.setLatencyHint)
  const { outputSelectionSupported } = useAudioIO()
  // Re-render when the engine's live block state changes (model/IR loads) -
  // graphStore doesn't track that, see engineVersion.ts.
  const engineVersion = useEngineVersion((s) => s.version)
  useTempoSync()
  useMetronome(engine.rig)
  useGlobalMixerSync(engine.rig, engine.diPlaying)
  useCaptureOversamplingSync(engine.rig)
  const globalMixerOpen = useGlobalMixerStore((s) => s.isOpen)
  const toggleGlobalMixer = useGlobalMixerStore((s) => s.toggle)
  const closeGlobalMixer = useGlobalMixerStore((s) => s.close)
  const globalMixerAlert = useGlobalMixerStore(hasGlobalMixerAlert)
  const isMobile = useIsMobile()
  const isPhone = useIsPhone()
  const [mobileToolsOpen, setMobileToolsOpen] = useState(false)
  const [mobileHelpOpen, setMobileHelpOpen] = useState(false)
  const [desktopHelpOpen, setDesktopHelpOpen] = useState(false)
  const isTourRunning = useTourStore((s) => s.isRunning)
  const openMidiManager = useMidiManager((s) => s.openManager)
  const midiManagerOpen = useMidiManager((s) => s.open)
  const closeMidiManager = useMidiManager((s) => s.closeManager)
  const presetManagerOpen = usePresetManager((s) => s.open)
  const closePresetManager = usePresetManager((s) => s.closeManager)
  const aiRigOpen = useAiRigStore((s) => s.open)
  const closeAiRig = useAiRigStore((s) => s.closeDialog)
  const settingsOpen = useSettingsStore((s) => s.open)
  const openSettings = useSettingsStore((s) => s.openSettings)
  const closeSettings = useSettingsStore((s) => s.closeSettings)
  const midiSupported = useMidiStore((s) => s.supported)
  const midiPermission = useMidiStore((s) => s.permission)
  const midiInputCount = useMidiStore((s) => s.inputs.length)
  const midiMappingCount = useMidiStore((s) => s.mappings.length)
  const midiConnected = midiSupported && midiPermission === 'granted' && midiInputCount > 0
  const midiStatusTitle = !midiSupported
    ? 'Web MIDI not supported in this browser'
    : midiPermission !== 'granted'
      ? 'MIDI not enabled'
      : `MIDI: ${midiInputCount} input${midiInputCount === 1 ? '' : 's'}, ${midiMappingCount} mapping${midiMappingCount === 1 ? '' : 's'}`

  const { latest: updateLatest, dismiss: dismissUpdate } = useUpdateCheck()
  const toastedTagRef = useRef<string | null>(null)
  const [aboutOpen, setAboutOpen] = useState(false)
  const playingKind = useMediaStore((s) => {
    const item = s.items.find((i) => i.id === s.activeId)
    if (!item) return null
    if (item.embed) return s.embedPlaying ? item.kind : null
    return s.playing ? item.kind : null
  })
  const theoryPlaying = useMediaStore((s) => s.theoryPlaying)
  const captureTraining = useCaptureActivity((s) => s.training)
  const [visualsRecording, setVisualsRecording] = useState(false)
  const viewStatusActive = (id: AppViewId) =>
    (id === 'rig' && activeView === 'rig') ||
    (id === 'theory' && theoryPlaying) ||
    (id === 'tabs' && playingKind === 'score') ||
    (id === 'player' && playingKind === 'audio') ||
    (id === 'visuals' && visualsRecording) ||
    (id === 'capture' && captureTraining)

  // Complete a Tone3000 OAuth redirect-back on launch, refresh the local
  // library metadata, and run the scene/preset boot decision: hydrate an
  // existing session, seed the offline starters if setup's already done, or
  // leave everything unhydrated so the first-run factory dialog can present
  // its options. Network-free when Tone3000 isn't configured.
  useEffect(() => {
    let current = true
    void handleTone3000CallbackOnLoad().then(() => {
      if (!isAuthPopup()) return restoreStashedRig()
    })
    void Tone3000Library.refresh()
    void bootstrapFactorySetup().then((status) => {
      if (current) setSetupStatus(status)
    })
    return () => {
      current = false
    }
  }, [])

  useEffect(() => {
    if (!isReady) return
    const timer = window.setTimeout(() => {
      for (const dialog of [
        PresetManager,
        Tone3000Browser,
        SettingsDialog,
        MidiManager,
        GlobalMixerDialog,
        AboutDialog,
      ])
        dialog.preload()
      preloadTours()
    }, DIALOG_PRELOAD_MS)
    return () => window.clearTimeout(timer)
  }, [isReady])

  // Shown as soon as the power is on, so fetched while the user is still at the power dialog.
  useEffect(() => {
    if (setupStatus === 'pending') FactorySetupDialog.preload()
  }, [setupStatus])

  const restoringRig = useSceneEngine(engine.rig, engine.context, engine.status)
  // Views (RIG | THEORY | TABS | PLAYER | VISUALS | CAPTURE): shared header, independent view containers.
  const availableViews = APP_VIEWS.filter((v) => v.available())
  const showMedia = availableViews.some((v) => isMediaView(v.id))
  // A shared THEORY link (#theory=...) opens straight on THEORY.
  const [activeView, setActiveView] = useState<AppViewId>(() =>
    showMedia && takeSharedTheory() ? 'theory' : 'rig',
  )
  const [mediaView, setMediaView] = useState<MediaViewId>(() =>
    isMediaView(activeView) ? activeView : 'theory',
  )
  const [mountedViews, setMountedViews] = useState<Set<AppViewId>>(
    () => new Set(['rig', activeView]),
  )
  const rigPaneRef = useRef<HTMLDivElement | null>(null)
  const mediaPaneRef = useRef<HTMLDivElement | null>(null)
  const visualsPaneRef = useRef<HTMLDivElement | null>(null)
  const capturePaneRef = useRef<HTMLDivElement | null>(null)
  const focusOnSwitchRef = useRef(false)

  const selectView = (id: AppViewId) => {
    focusOnSwitchRef.current = true
    useViewHistoryStore.getState().setActiveView(id)
    if (isMediaView(id)) setMediaView(id)
    setActiveView(id)
    setMountedViews((prev) => {
      if (prev.has(id)) return prev
      const next = new Set(prev)
      next.add(id)
      return next
    })
  }

  useEffect(() => {
    useViewHistoryStore.getState().setActiveView(activeView)
  }, [activeView])

  useEffect(() => {
    if (!focusOnSwitchRef.current) return
    focusOnSwitchRef.current = false
    const pane =
      activeView === 'rig'
        ? rigPaneRef.current
        : isMediaView(activeView)
          ? mediaPaneRef.current
          : activeView === 'visuals'
            ? visualsPaneRef.current
            : capturePaneRef.current
    pane?.focus({ preventScroll: true })
  }, [activeView])

  const currentViewDef = availableViews.find((v) => v.id === activeView) ?? availableViews[0]!
  const isFullWidthView = currentViewDef.fullWidth

  useMediaTransport(
    engine.rig,
    engine.context,
    isReady,
    engine.tunerAnalyser as AnalyserLike | null,
  )
  useOnboardingController({
    activeView,
    selectView,
    isReady,
    setupStatus,
    isMobile,
    showMedia,
  })
  useMediaShortcuts(
    showMedia && (activeView === 'tabs' || activeView === 'player') && !isTourRunning,
  )
  useSceneHotkeys(activeView === 'rig' && !isTourRunning)
  useUndoRedoHotkeys(!isTourRunning)
  useAppShortcuts({
    activeView,
    views: availableViews.map((v) => v.id),
    selectView,
    isPluginShell,
    enabled: !isTourRunning,
  })
  useUnsavedChangesUnloadGuard(engine.rig)
  useMidiEngine()

  useEffect(() => {
    if (isMobile) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== '?' || e.metaKey || e.ctrlKey || e.altKey) return
      if (e.repeat || e.isComposing || isTourRunning) return
      if (isEditableTarget(e.target) || isEditableTarget(document.activeElement)) return
      const targetEl = e.target as HTMLElement | null
      if (targetEl?.closest?.('[data-tab-editor]')) return
      e.preventDefault()
      setDesktopHelpOpen((v) => !v)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [isMobile, isTourRunning])

  // Post-power-on update toast — PowerGate already shows the banner pre-power-on
  useEffect(() => {
    if (isReady && updateLatest && toastedTagRef.current !== updateLatest.tag) {
      toastedTagRef.current = updateLatest.tag
      // also surface via persistent in-app banner; toast is optional transient
    }
  }, [isReady, updateLatest])

  const rigCanUndo = useHistoryStore((s) => s.canUndo)
  const rigCanRedo = useHistoryStore((s) => s.canRedo)
  const rigUndo = useHistoryStore((s) => s.undo)
  const rigRedo = useHistoryStore((s) => s.redo)
  useRegisterViewHistory('rig', {
    label: 'rig change',
    canUndo: rigCanUndo,
    canRedo: rigCanRedo,
    undo: rigUndo,
    redo: rigRedo,
  })

  const activeHistory = useViewHistoryStore((s) => s.controllers[activeView] ?? null)
  const canUndo = activeHistory?.canUndo ?? false
  const canRedo = activeHistory?.canRedo ?? false
  const historySuffix = activeHistory?.label ? ` ${activeHistory.label}` : ''
  const isMac = typeof navigator !== 'undefined' && /Mac|iPhone|iPad|iPod/.test(navigator.platform)
  const undoTitle = `Undo${historySuffix} (${isMac ? '⌘Z' : 'Ctrl+Z'})`
  const redoTitle = `Redo${historySuffix} (${isMac ? '⇧⌘Z' : 'Ctrl+Shift+Z / Ctrl+Y'})`

  useEffect(() => {
    if (engine.rig && engine.context) setHistoryTarget({ rig: engine.rig, context: engine.context })
    else setHistoryTarget(null)
  }, [engine.rig, engine.context])

  const tone3000Target = useTone3000Target(engine.rig, browser.target, engineVersion)
  const hasMobileTabBar = isMobile && availableViews.length > 1
  const mediaMounted =
    mountedViews.has('theory') || mountedViews.has('tabs') || mountedViews.has('player')

  useEffect(() => {
    if (!isMobile) setMobileToolsOpen(false)
    if (!isMobile) setMobileHelpOpen(false)
    else setDesktopHelpOpen(false)
  }, [isMobile])

  useEffect(() => {
    const root = document.documentElement
    root.style.setProperty(
      '--bottom-chrome-offset',
      hasMobileTabBar ? 'calc(var(--mobile-tabbar-h) + env(safe-area-inset-bottom, 0px))' : '0px',
    )
    return () => {
      root.style.setProperty('--bottom-chrome-offset', '0px')
    }
  }, [hasMobileTabBar])

  const chassisClassName = [
    styles.chassis,
    isFullWidthView ? styles.chassisFull : '',
    isPhone && activeView === 'rig' ? styles.chassisPhoneRig : '',
    hasMobileTabBar ? styles.chassisWithTabBar : '',
  ]
    .filter(Boolean)
    .join(' ')

  return (
    <div className={chassisClassName}>
      {isMobile ? (
        <header className={`${styles.header} ${styles.mobileHeader}`}>
          <button
            type="button"
            className={`${styles.brand} ${styles.brandButton}`}
            onClick={() => setAboutOpen(true)}
            aria-label="About OpenAxe"
            title="About OpenAxe — click for credits and info"
          >
            <Wordmark version={pkg.version} />
          </button>

          <div className={styles.mobileHeaderActions}>
            <HardwareButton
              label="Undo"
              size="small"
              disabled={!canUndo}
              title={undoTitle}
              icon={<UndoIcon size={15} />}
              iconOnly
              onClick={() => void activeHistory?.undo()}
            />
            <HardwareButton
              label="Redo"
              size="small"
              disabled={!canRedo}
              title={redoTitle}
              icon={<RedoIcon size={15} />}
              iconOnly
              onClick={() => void activeHistory?.redo()}
            />
            <TempoControl isMobile={isMobile} />
            <CameraControl isMobile />
            {isReady && !isPluginShell && (
              <HardwareButton
                label="Power off"
                size="small"
                icon={<PowerIcon size={16} />}
                iconOnly
                active
                tone="on"
                onClick={() => void engine.powerOff()}
              />
            )}
            <span data-tour="mobile-header-tools" style={{ display: 'inline-flex' }}>
              <HardwareButton
                label="Tools"
                ariaLabel="Tools & settings"
                size="small"
                icon={<DotsHorizontalIcon size={16} />}
                iconOnly
                active={mobileToolsOpen || midiConnected}
                tone={midiConnected ? 'on' : 'selected'}
                onClick={() => setMobileToolsOpen(true)}
                title="Theme, settings, MIDI, help, and performance"
              />
            </span>
          </div>
        </header>
      ) : (
        <header className={styles.header}>
          <button
            type="button"
            className={`${styles.headerGroup} ${styles.brand} ${styles.brandButton}`}
            onClick={() => setAboutOpen(true)}
            aria-label="About OpenAxe"
            title="About OpenAxe — click for credits and info"
          >
            <Wordmark version={pkg.version} />
          </button>

          {availableViews.length > 1 && (
            <div data-tour="nav-views" style={{ display: 'inline-flex' }}>
              <ButtonGroup
                mode="nav"
                label="Views"
                size="medium"
                className={styles.viewNav}
                value={activeView}
                onChange={selectView}
                items={availableViews.map((view) => {
                  const statusActive = viewStatusActive(view.id)
                  return {
                    value: view.id,
                    label: view.label,
                    className: statusActive ? styles.viewStatusActive : undefined,
                    title: view.title,
                  }
                })}
              />
            </div>
          )}

          <div className={styles.headerGroupWrapper}>
            <div className={styles.headerGroup}>
              <HardwareButton
                label="Undo"
                size="small"
                disabled={!canUndo}
                title={undoTitle}
                icon={<UndoIcon size={12} />}
                iconOnly
                onClick={() => void activeHistory?.undo()}
              />
              <HardwareButton
                label="Redo"
                size="small"
                disabled={!canRedo}
                title={redoTitle}
                icon={<RedoIcon size={12} />}
                iconOnly
                onClick={() => void activeHistory?.redo()}
              />
            </div>

            <div className={styles.headerGroup}>
              <span data-tour="header-tempo" style={{ display: 'inline-flex' }}>
                <TempoControl isMobile={isMobile} />
              </span>
              <CameraControl />
              {!isPluginShell && (
                <span data-tour="header-mixer" style={{ display: 'inline-flex' }}>
                  <HardwareButton
                    label="Global Mixer"
                    icon={<MixerIcon size={17} />}
                    iconOnly
                    active={globalMixerOpen || globalMixerAlert}
                    tone="on"
                    onClick={toggleGlobalMixer}
                    title="Global Mixer (M)"
                  />
                </span>
              )}
              <HardwareButton
                label="Settings"
                icon={<SettingsIcon size={17} />}
                iconOnly
                onClick={() => openSettings()}
                title="Open app settings (S)"
              />
              <HardwareButton
                label="MIDI"
                icon={<MidiIcon size={20} />}
                iconOnly
                active={midiConnected}
                tone="on"
                onClick={openMidiManager}
                title={`${midiStatusTitle} (I)`}
              />
              <HelpMenu
                activeView={activeView}
                selectView={selectView}
                isPluginShell={isPluginShell}
                showMedia={showMedia}
                open={desktopHelpOpen}
                onOpenChange={setDesktopHelpOpen}
              />
              {/* No power switch in a plugin: the DAW decides when the plugin runs,
                and powering off here would only stop the UI's own view of a graph
                that keeps processing — leaving no obvious way back. */}
              {isReady && !isPluginShell && (
                <HardwareButton
                  label="Power off"
                  icon={<PowerIcon size={18} />}
                  iconOnly
                  active
                  tone="on"
                  onClick={() => void engine.powerOff()}
                />
              )}
            </div>
          </div>
        </header>
      )}

      {engine.error && <div className={styles.errorBanner}>{engine.error}</div>}
      {updateLatest && isReady && (
        <div className={styles.updateBanner} role="status" aria-live="polite">
          <span>New version {updateLatest.tag} available</span>
          <span style={{ display: 'flex', gap: '8px', alignItems: 'center' }}>
            <a href={LANDING_DOWNLOAD_URL} target="_blank" rel="noopener">
              Download
            </a>
            <HardwareButton
              size="small"
              label="Dismiss"
              ariaLabel="Dismiss update"
              onClick={dismissUpdate}
            />
          </span>
        </div>
      )}
      {micError && engine.status === 'ready' && !engine.micGranted && (
        <div className={styles.errorBanner}>
          {micError.includes('NotAllowedError') || micError.includes('Permission')
            ? 'Mic access denied — check browser permissions to enable audio input.'
            : `Mic error: ${micError}`}
        </div>
      )}

      <div className={styles.viewStage}>
        <div
          ref={rigPaneRef}
          tabIndex={-1}
          className={`${styles.viewPane} ${styles.rigPane} ${activeView !== 'rig' ? styles.viewPaneInactive : ''}`}
          aria-hidden={activeView !== 'rig' || undefined}
          inert={activeView !== 'rig' ? true : undefined}
        >
          <ViewActiveContext value={activeView === 'rig'}>
            <RigBar rig={engine.rig} />

            <main className={styles.main}>
              <GridEditor
                rig={engine.rig}
                tunerAnalyser={engine.tunerAnalyser}
                tunerAnalyserL={engine.tunerAnalyserL}
                tunerAnalyserR={engine.tunerAnalyserR}
                analyserL={engine.analyserL}
                analyserR={engine.analyserR}
                outputSelectionSupported={outputSelectionSupported}
                context={engine.context}
                engine={engine}
                restoring={restoringRig || (isReady && setupStatus === 'boot')}
              />
            </main>
          </ViewActiveContext>
        </div>

        {showMedia && mediaMounted && (
          <div
            ref={mediaPaneRef}
            tabIndex={-1}
            className={`${styles.viewPane} ${styles.learnPane} ${!isMediaView(activeView) ? styles.viewPaneInactive : ''}`}
            aria-hidden={!isMediaView(activeView) || undefined}
            inert={!isMediaView(activeView) ? true : undefined}
          >
            <main className={styles.learnMain}>
              <MediaCenter
                when={isMediaView(activeView)}
                onLoadError={() => selectView('rig')}
                view={mediaView}
                active={isMediaView(activeView)}
                onSelectView={selectView}
              />
            </main>
          </div>
        )}

        {mountedViews.has('visuals') && (
          <div
            ref={visualsPaneRef}
            tabIndex={-1}
            className={`${styles.viewPane} ${styles.learnPane} ${activeView !== 'visuals' ? styles.viewPaneInactive : ''}`}
            aria-hidden={activeView !== 'visuals' || undefined}
            inert={activeView !== 'visuals' ? true : undefined}
          >
            <main className={styles.learnMain}>
              <Suspense fallback={null}>
                <VisualsView
                  active={activeView === 'visuals'}
                  context={engine.context}
                  rig={engine.rig as { outputNode?: unknown } | null}
                  outputAnalyser={engine.analyser}
                  inputAnalyser={engine.tunerAnalyser}
                  onRecordingChange={setVisualsRecording}
                />
              </Suspense>
            </main>
          </div>
        )}

        {mountedViews.has('capture') && (
          <div
            ref={capturePaneRef}
            tabIndex={-1}
            className={`${styles.viewPane} ${styles.learnPane} ${activeView !== 'capture' ? styles.viewPaneInactive : ''}`}
            aria-hidden={activeView !== 'capture' || undefined}
            inert={activeView !== 'capture' ? true : undefined}
          >
            <main className={styles.learnMain}>
              <Suspense fallback={null}>
                <CaptureView
                  active={activeView === 'capture'}
                  rig={engine.rig}
                  context={engine.context}
                  onSwitchToRig={() => selectView('rig')}
                />
              </Suspense>
            </main>
          </div>
        )}
      </div>

      <Tone3000Browser
        when={browser.open}
        onLoadError={browser.closeBrowser}
        target={tone3000Target}
        context={engine.context}
        rig={engine.rig}
      />
      <PresetManager
        when={presetManagerOpen}
        onLoadError={closePresetManager}
        rig={engine.rig}
        context={engine.context}
      />
      <AiRigDialog
        when={aiRigOpen}
        onLoadError={closeAiRig}
        rig={engine.rig}
        context={engine.context}
      />
      <MidiManager when={midiManagerOpen} onLoadError={closeMidiManager} />
      <SettingsDialog
        when={settingsOpen}
        onLoadError={closeSettings}
        open={settingsOpen}
        onClose={closeSettings}
        rig={engine.rig}
        context={engine.context}
        status={engine.status}
        outputSelectionSupported={outputSelectionSupported}
        onPowerOff={engine.powerOff}
        onPowerOn={engine.powerOn}
      />
      <PowerGate
        status={engine.status}
        error={engine.error}
        latencyHint={latencyHint}
        onLatencyChange={setLatencyHint}
        outputSelectionSupported={outputSelectionSupported}
        onPowerOn={(opts) => void engine.powerOn(opts)}
      />
      <FactorySetupDialog
        when={setupStatus === 'pending' && isReady}
        // Not marked as done, so it is offered again at the next start.
        onLoadError={() => setSetupStatus('done')}
        open={setupStatus === 'pending' && isReady}
        onDone={() => setSetupStatus('done')}
      />
      <AboutDialog
        when={aboutOpen}
        onLoadError={() => setAboutOpen(false)}
        open={aboutOpen}
        onClose={() => setAboutOpen(false)}
      />
      {!isPluginShell && (
        <GlobalMixerDialog when={globalMixerOpen} onLoadError={closeGlobalMixer} rig={engine.rig} />
      )}
      {hasMobileTabBar && (
        <MobileTabBar
          value={activeView}
          onChange={selectView}
          items={availableViews.map((view) => {
            const ViewIcon = VIEW_ICONS[view.id]
            const statusActive = viewStatusActive(view.id)
            return {
              value: view.id,
              label: view.label,
              icon: <ViewIcon size={19} />,
              statusActive,
              title: view.title,
            }
          })}
        />
      )}
      {isMobile && (
        <>
          <MobileToolsSheet
            open={mobileToolsOpen}
            onClose={() => setMobileToolsOpen(false)}
            theme={theme}
            onThemeChange={setTheme}
            context={engine.context}
            midiConnected={midiConnected}
            midiStatusTitle={midiStatusTitle}
            onOpenSettings={() => openSettings()}
            onOpenMidi={openMidiManager}
            onOpenMixer={isPluginShell ? undefined : toggleGlobalMixer}
            mixerAlert={globalMixerAlert}
            onOpenHelp={() => setMobileHelpOpen(true)}
            onOpenAbout={() => setAboutOpen(true)}
          />
          <HelpSheet
            open={mobileHelpOpen}
            onClose={() => setMobileHelpOpen(false)}
            activeView={activeView}
            selectView={selectView}
            isPluginShell={isPluginShell}
            showMedia={showMedia}
          />
        </>
      )}
      <CameraParamModal />
      <CameraWindow />
      <GestureIndicator />
      <Toaster />
      {import.meta.env.DEV && MediaStudioOverlay && !isPluginShell && (
        <Suspense fallback={null}>
          <MediaStudioOverlay />
        </Suspense>
      )}
    </div>
  )
}

export default App
