import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  BottomSheet,
  HardwareButton,
  Select,
  HardwareSwitch,
  toast,
  type BottomSheetDetent,
} from '@openaxe/ui'

import { useIsMobile } from '../hooks/useViewport'
import { useRegisterViewHistory } from '../hooks/useRegisterViewHistory'
import { VIDEO_SIZES } from '../media/videoFormats'
import { cameraController } from '../motion/cameraController'
import { isMotionFeatureId, requiredTasksForFeatures } from '../motion/features'
import type { VisionTask } from '../motion/types'
import { getShellKind } from '../native/openaxe'
import { useSettingsStore } from '../state/settingsStore'
import { useMotionStore } from '../state/motionStore'
import { FeatureMeters } from './ui/FeatureMeters'
import { ModulationEditor } from './ui/ModulationEditor'
import { ParamControl } from './ui/ParamControl'
import { PresetBar } from './ui/PresetBar'
import { SceneList } from './ui/SceneList'
import { VisualsEngine, type AudioTap, type EngineStatus } from './engine/VisualsEngine'
import type { AudioPointerTrigger } from './engine/AudioPointer'
import { downloadBlob, recordingSupported, startRecording, type Recording } from './engine/recorder'
import { scaleReaction } from './modulation'
import { SCENES, findScene } from './registry'
import { NO_FILTER } from './sceneFilter'
import type { AudioFeatures } from './audio/features'
import type { SceneParam, ScenePointerEvent } from './types'
import { useVisualsMidi } from './useVisualsMidi'
import { redoVisuals, undoVisuals, useVisualsHistory } from './visualsHistory'
import {
  resolveModulations,
  resolveParams,
  useVisualsStore,
  type AudioSourceMode,
} from './visualsStore'
import styles from './ui/Visuals.module.css'

export interface VisualsViewProps {
  /** The view is on screen (rendering pauses while hidden, unless recording). */
  active: boolean
  context: AudioContext | null
  rig: { outputNode?: unknown } | null
  /** Post-rig output tap (256-pt; used where a bigger tap cannot be made, e.g. desktop). */
  outputAnalyser: AudioTap | null
  /** Dry input tap (4096-pt, the tuner's). */
  inputAnalyser: AudioTap | null
  /** Notifies the shell when live visual recording starts or stops. */
  onRecordingChange?: (recording: boolean) => void
}

const SOURCE_LABEL: Record<AudioSourceMode, string> = {
  hybrid: 'Hybrid: pitch from input, tone from output',
  input: 'Input: dry guitar',
  output: 'Output: what you hear',
}

const TRIGGER_LABEL: Record<AudioPointerTrigger, string> = {
  both: 'Volume and attack',
  volume: 'Volume',
  attack: 'Attack',
  off: 'Off',
}

const FPS_CAP_OPTIONS = [30, 45, 60, 90, 120, 144, 240] as const
const RECORD_FPS_OPTIONS = [30, 60, 90, 120, 144, 240] as const

const isWebAudio = (context: unknown): context is AudioContext =>
  typeof AudioContext !== 'undefined' && context instanceof AudioContext
const isAudioNode = (node: unknown): node is AudioNode =>
  typeof AudioNode !== 'undefined' && node instanceof AudioNode

function formatTime(seconds: number) {
  const m = Math.floor(seconds / 60)
  const s = Math.floor(seconds % 60)
  return `${m}:${s.toString().padStart(2, '0')}`
}

export function VisualsView({
  active,
  context,
  rig,
  outputAnalyser,
  inputAnalyser,
  onRecordingChange,
}: VisualsViewProps) {
  const canUndo = useVisualsHistory((s) => s.canUndo)
  const canRedo = useVisualsHistory((s) => s.canRedo)
  useRegisterViewHistory('visuals', {
    label: 'visuals change',
    canUndo,
    canRedo,
    undo: undoVisuals,
    redo: redoVisuals,
  })
  const stageRef = useRef<HTMLDivElement>(null)
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const engineRef = useRef<VisualsEngine | null>(null)
  const [engineReady, setEngineReady] = useState(false)
  const [status, setStatus] = useState<EngineStatus>({ kind: 'idle' })
  const [fps, setFps] = useState(0)
  const [displayFps, setDisplayFps] = useState<number | null>(null)
  const [backend, setBackend] = useState<string | null>(null)
  const isMobile = useIsMobile()
  const [mobileSheet, setMobileSheet] = useState<'visuals' | 'controls' | null>(null)
  const [mobileVisualsDetent, setMobileVisualsDetent] = useState<BottomSheetDetent>('half')
  const [mobileDetent, setMobileDetent] = useState<BottomSheetDetent>('half')
  const [fullscreen, setFullscreen] = useState(false)
  const [chromeVisible, setChromeVisible] = useState(true)
  const [recording, setRecording] = useState<{
    rec: Recording
    startedAt: number
    cleanup: () => void
  } | null>(null)
  const [elapsed, setElapsed] = useState(0)
  const [features, setFeatures] = useState<Readonly<AudioFeatures> | null>(null)
  const [sceneFilter, setSceneFilter] = useState(NO_FILTER)
  const [canRecord, setCanRecord] = useState(false)

  const store = useVisualsStore()
  const def = findScene(store.sceneId)
  const sceneState = store.scenes[def.id]
  const params = useMemo(() => resolveParams(def, sceneState), [def, sceneState])
  const mods = useMemo(() => resolveModulations(def, sceneState), [def, sceneState])
  const reaction = sceneState?.reaction ?? 1
  const rebuildKey = useMemo(
    () =>
      JSON.stringify(
        def.params.filter((p) => p.type !== 'action' && p.rebuild).map((p) => params[p.key]),
      ),
    [def, params],
  )

  // ——— Engine lifecycle ———
  useEffect(() => {
    const canvas = canvasRef.current
    if (!canvas) return
    const engine = new VisualsEngine(canvas, {
      status: setStatus,
      fps: setFps,
      displayFps: setDisplayFps,
    })
    engineRef.current = engine
    let cancelled = false
    engine
      .init()
      .then(() => {
        if (cancelled) return
        setBackend(engine.backend)
        setFeatures(engine.features)
        setCanRecord(recordingSupported(canvas))
        setEngineReady(true)
      })
      .catch((error: unknown) => {
        if (cancelled) return
        console.error('[visuals] renderer init failed', error)
        setStatus({
          kind: 'error',
          message: 'Neither WebGPU nor WebGL2 is available in this browser, so visuals cannot run.',
        })
      })
    return () => {
      cancelled = true
      engine.dispose()
      engineRef.current = null
      setDisplayFps(null)
      setEngineReady(false)
    }
  }, [])

  // Viewport size.
  useEffect(() => {
    const stage = stageRef.current
    if (!stage) return
    const ro = new ResizeObserver(() => {
      const r = stage.getBoundingClientRect()
      engineRef.current?.setViewport(r.width, r.height)
    })
    ro.observe(stage)
    return () => ro.disconnect()
  }, [engineReady])

  // ——— Audio taps ———
  // Wider than the meters' 256-pt tap: timbre needs real frequency resolution.
  // Web Audio only; the desktop shell falls back to its own output tap.
  const bigOutputTap = useMemo(
    () =>
      isWebAudio(context) && isAudioNode(rig?.outputNode)
        ? new AnalyserNode(context, { fftSize: 2048, smoothingTimeConstant: 0 })
        : null,
    [context, rig],
  )
  useEffect(() => {
    const out = rig?.outputNode
    if (!bigOutputTap || !isAudioNode(out)) return
    out.connect(bigOutputTap)
    return () => {
      try {
        out.disconnect(bigOutputTap)
      } catch {
        // already gone with the rig
      }
    }
  }, [bigOutputTap, rig])

  useEffect(() => {
    const engine = engineRef.current
    if (!engine) return
    const output: AudioTap | null = bigOutputTap ?? outputAnalyser
    const input = inputAnalyser
    const pick = (a: AudioTap | null, b: AudioTap | null) => a ?? b
    const taps =
      store.source === 'input'
        ? { spectral: pick(input, output), pitch: pick(input, output) }
        : store.source === 'output'
          ? { spectral: pick(output, input), pitch: pick(output, input) }
          : { spectral: pick(output, input), pitch: pick(input, output) }
    engine.setTaps({ ...taps, sampleRate: context?.sampleRate ?? 48000 })
  }, [engineReady, bigOutputTap, outputAnalyser, inputAnalyser, store.source, context])

  // ——— Settings -> engine ———
  useEffect(() => {
    engineRef.current?.setAnalysis(store.analysis)
  }, [engineReady, store.analysis])

  useEffect(() => {
    engineRef.current?.setAudioPointer(store.audioPointer)
  }, [engineReady, store.audioPointer])

  useEffect(() => {
    engineRef.current?.setPerformance(
      store.performance.resolution,
      recording ? store.record.fps : store.performance.fpsCap,
    )
  }, [engineReady, store.performance, store.record.fps, recording])

  useEffect(() => {
    engineRef.current?.setPaused(!active && !recording)
  }, [engineReady, active, recording])

  // Scene load / rebuild. params are read through a ref so ordinary param
  // edits do not reload the scene - only a scene switch or a rebuild param.
  const paramsRef = useRef(params)
  useEffect(() => {
    paramsRef.current = params
  }, [params])
  useEffect(() => {
    if (!engineReady) return
    void engineRef.current?.loadScene(def, paramsRef.current)
  }, [engineReady, def, rebuildKey])

  useEffect(() => {
    engineRef.current?.setParams(params)
  }, [engineReady, params])

  useEffect(() => {
    engineRef.current?.setModulations(scaleReaction(mods, reaction))
  }, [engineReady, mods, reaction])

  const runAction = useCallback((key: string) => engineRef.current?.action(key), [])
  useVisualsMidi(runAction)

  // Camera motion integration (PRD §6.3 V1–V3, §6.1 M9):
  // - Tell cameraController only the vision tasks required by active motion routes.
  // - Optional gesture triggers (off by default): openPalm -> next scene, fist -> first action param.
  const isPlugin = getShellKind() === 'plugin'
  const cameraStatus = useMotionStore((s) => s.status)
  const openSettings = useSettingsStore((s) => s.openSettings)
  const [gestureTriggersEnabled, setGestureTriggersEnabled] = useState(false)

  useEffect(() => {
    if (!active) return
    const sources = mods.filter((m) => m.enabled).map((m) => m.source)
    const features = sources.filter(isMotionFeatureId)
    const tasks = new Set<VisionTask>(features.length > 0 ? requiredTasksForFeatures(features) : [])
    if (gestureTriggersEnabled) tasks.add('hands')
    cameraController.requestTasks('visuals', [...tasks])
    return () => cameraController.requestTasks('visuals', null)
  }, [active, mods, gestureTriggersEnabled])

  useEffect(() => {
    if (!active || !gestureTriggersEnabled || isPlugin) return
    const firstAction = def.params.find((p) => p.type === 'action')
    return cameraController.onGestureTrigger(
      (gesture) => {
        if (gesture === 'openPalm') {
          const idx = SCENES.findIndex((s) => s.id === def.id)
          const next = SCENES[(idx + 1) % SCENES.length]
          if (next) store.selectScene(next.id)
        } else if (gesture === 'fist') {
          if (firstAction) runAction(firstAction.key)
        }
      },
      // Claimed here, so it doesn't change the rig too. The rest still reach it.
      (gesture) =>
        gesture === 'openPalm'
          ? 'Next visual'
          : gesture === 'fist'
            ? (firstAction?.label ?? null)
            : undefined,
    )
  }, [active, gestureTriggersEnabled, isPlugin, def, store, runAction])

  // ——— Pointer -> scene ———
  const onPointer =
    (type: ScenePointerEvent['type']) => (e: React.PointerEvent<HTMLCanvasElement>) => {
      const rect = e.currentTarget.getBoundingClientRect()
      if (type === 'down') e.currentTarget.setPointerCapture(e.pointerId)
      engineRef.current?.pointer({
        type,
        id: e.pointerId,
        x: e.clientX - rect.left,
        y: e.clientY - rect.top,
      })
      if (fullscreen) poke()
    }

  // ——— Fullscreen ———
  const hideTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const poke = useCallback(() => {
    setChromeVisible(true)
    if (hideTimer.current) clearTimeout(hideTimer.current)
    hideTimer.current = setTimeout(() => setChromeVisible(false), 2500)
  }, [])
  useEffect(() => {
    const onChange = () => {
      const fs = document.fullscreenElement === stageRef.current
      setFullscreen(fs)
      if (fs) poke()
      else {
        setChromeVisible(true)
        if (hideTimer.current) clearTimeout(hideTimer.current)
      }
    }
    document.addEventListener('fullscreenchange', onChange)
    return () => document.removeEventListener('fullscreenchange', onChange)
  }, [poke])
  const toggleFullscreen = () => {
    if (document.fullscreenElement) void document.exitFullscreen()
    else
      stageRef.current?.requestFullscreen?.().catch(() => {
        toast.error('Fullscreen was blocked by the browser.')
      })
  }

  // ——— Recording ———
  const recordSize = VIDEO_SIZES.find((s) => s.id === store.record.sizeId) ?? VIDEO_SIZES[0]!
  const displayRateLabel = displayFps ? `Display rate (${displayFps} fps)` : 'Display rate'
  const recordFpsLabel = store.record.fps > 0 ? `${store.record.fps} fps` : displayRateLabel
  useEffect(() => {
    if (!recording) return
    const id = setInterval(() => setElapsed((performance.now() - recording.startedAt) / 1000), 250)
    return () => clearInterval(id)
  }, [recording])

  const startRec = async () => {
    const engine = engineRef.current
    const canvas = canvasRef.current
    if (!engine || !canvas) return
    const targetRecordFps = store.record.fps
    const effectiveFps =
      targetRecordFps > 0 ? targetRecordFps : (engine.displayFps ?? displayFps ?? 60)
    const restorePerf = () => {
      const perf = useVisualsStore.getState().performance
      engine.setPerformance(perf.resolution, perf.fpsCap)
    }
    engine.setFixedSize({ width: recordSize.width, height: recordSize.height })
    engine.setPerformance(store.performance.resolution, targetRecordFps)
    // Let one frame render at the new size and pacing before capture starts.
    await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))
    let audio: MediaStream | null = null
    let disconnect = () => {}
    const out = rig?.outputNode
    if (isWebAudio(context) && isAudioNode(out)) {
      const dest = context.createMediaStreamDestination()
      out.connect(dest)
      audio = dest.stream
      disconnect = () => {
        try {
          out.disconnect(dest)
        } catch {
          // rig already torn down
        }
      }
    }
    try {
      const rec = startRecording(canvas, targetRecordFps, audio, { effectiveFps })
      setElapsed(0)
      setRecording({
        rec,
        startedAt: performance.now(),
        cleanup: () => {
          disconnect()
          engine.setFixedSize(null)
          restorePerf()
        },
      })
      if (!audio) toast('Recording without audio: no audio graph is available here.')
    } catch (error) {
      disconnect()
      engine.setFixedSize(null)
      restorePerf()
      toast.error(error instanceof Error ? error.message : 'Could not start recording')
    }
  }

  const stopRec = async () => {
    if (!recording) return
    const { rec, cleanup } = recording
    setRecording(null)
    try {
      const blob = await rec.stop()
      const stamp = new Date().toISOString().replace(/[:T]/g, '-').slice(0, 19)
      downloadBlob(blob, `openaxe-${def.id}-${stamp}.${rec.ext}`)
      toast.success('Video saved to your downloads.')
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'Recording failed')
    } finally {
      cleanup()
    }
  }

  const recordingRef = useRef(recording)
  const onRecordingChangeRef = useRef(onRecordingChange)
  useEffect(() => {
    onRecordingChangeRef.current = onRecordingChange
  }, [onRecordingChange])
  useEffect(() => {
    recordingRef.current = recording
    onRecordingChangeRef.current?.(Boolean(recording))
  }, [recording])
  useEffect(
    () => () => {
      // Unmount mid-recording: stop capture and drop it.
      recordingRef.current?.rec.cancel()
      recordingRef.current?.cleanup()
      onRecordingChangeRef.current?.(false)
    },
    [],
  )

  // ——— Panel model ———
  const groups = useMemo(() => {
    const map = new Map<string, SceneParam[]>()
    for (const p of def.params) map.set(p.group, [...(map.get(p.group) ?? []), p])
    return [...map.entries()]
  }, [def])
  const modulatedKeys = useMemo(
    () => new Set(mods.filter((m) => m.enabled && m.amount !== 0).map((m) => m.param)),
    [mods],
  )

  const statusOverlay =
    status.kind === 'loading' ? (
      <div className={styles.overlayMessage}>Compiling {def.name}</div>
    ) : status.kind === 'error' ? (
      <div className={`${styles.overlayMessage} ${styles.overlayError}`} role="alert">
        {status.message}
      </div>
    ) : null

  const panelBody = (
    <>
      <header className={styles.panelHeader}>
        {!isMobile && <h2 className={styles.panelTitle}>{def.name}</h2>}
        {def.description && <p className={styles.hint}>{def.description}</p>}
        <p className={styles.credit}>
          By{' '}
          {def.credit.url ? (
            <a href={def.credit.url} target="_blank" rel="noreferrer noopener">
              {def.credit.author}
            </a>
          ) : (
            def.credit.author
          )}
          {def.credit.license ? ` · ${def.credit.license}` : ''}
          {def.credit.note ? <span className={styles.creditNote}>{def.credit.note}</span> : null}
        </p>
        <PresetBar def={def} sceneState={sceneState} />
      </header>

      <details className={styles.section} open data-tour="visuals-audio-source">
        <summary>Audio</summary>
        <div className={styles.sectionBody}>
          <Select
            label="Listen to"
            value={store.source}
            onChange={(e) => store.setSource(e.target.value as AudioSourceMode)}
          >
            {(Object.keys(SOURCE_LABEL) as AudioSourceMode[]).map((k) => (
              <option key={k} value={k}>
                {SOURCE_LABEL[k]}
              </option>
            ))}
          </Select>
          <SliderRow
            label="Responsiveness"
            hint={
              store.analysis.responsiveness < 0.34
                ? 'smooth'
                : store.analysis.responsiveness > 0.66
                  ? 'punchy'
                  : 'balanced'
            }
            min={0}
            max={1}
            step={0.01}
            value={store.analysis.responsiveness}
            onChange={(v) => store.setAnalysis({ responsiveness: v })}
          />
          <SliderRow
            label="Sensitivity"
            hint={`${store.analysis.sensitivity.toFixed(2)}×`}
            min={-2}
            max={2}
            step={0.01}
            value={Math.log2(store.analysis.sensitivity)}
            onChange={(v) => store.setAnalysis({ sensitivity: 2 ** v })}
          />
          <SliderRow
            label="Noise gate"
            hint={`${store.analysis.gateDb} dB`}
            min={-90}
            max={-30}
            step={1}
            value={store.analysis.gateDb}
            onChange={(v) => store.setAnalysis({ gateDb: v })}
          />
          {def.audioGesture && (
            <>
              <Select
                label="Play as click and drag"
                value={store.audioPointer.trigger}
                onChange={(e) =>
                  store.setAudioPointer({ trigger: e.target.value as AudioPointerTrigger })
                }
              >
                {(Object.keys(TRIGGER_LABEL) as AudioPointerTrigger[]).map((k) => (
                  <option key={k} value={k}>
                    {TRIGGER_LABEL[k]}
                  </option>
                ))}
              </Select>
              {store.audioPointer.trigger !== 'off' && (
                <SliderRow
                  label="Drag strength"
                  hint={`${Math.round(store.audioPointer.strength * 100)}%`}
                  min={0}
                  max={2}
                  step={0.05}
                  value={store.audioPointer.strength}
                  onChange={(v) => store.setAudioPointer({ strength: v })}
                />
              )}
            </>
          )}
          <HardwareSwitch
            label="Feature meters"
            checked={store.showMeters}
            onChange={store.setShowMeters}
          />
          {store.showMeters && <FeatureMeters features={features} />}
        </div>
      </details>

      <details className={styles.section} open data-tour="visuals-modulation">
        <summary>Audio &amp; Motion routes</summary>
        <div className={styles.sectionBody}>
          {!isPlugin && (
            <div className={styles.rowActions}>
              <HardwareButton
                size="small"
                label={cameraStatus === 'running' ? 'Camera settings (On)' : 'Camera settings'}
                active={cameraStatus === 'running'}
                tone="on"
                onClick={() => openSettings('camera')}
              />
              <HardwareSwitch
                label="Gesture triggers"
                checked={gestureTriggersEnabled}
                onChange={setGestureTriggersEnabled}
              />
            </div>
          )}
          <SliderRow
            label="Reaction"
            hint={`${Math.round(reaction * 100)}%`}
            min={0}
            max={2}
            step={0.05}
            value={reaction}
            onChange={(v) => store.setReaction(def.id, v)}
          />
          <ModulationEditor
            def={def}
            mods={mods}
            customized={sceneState?.modulations != null || reaction !== 1}
            onChange={(next) => store.setModulations(def.id, next)}
            onReset={() => store.resetModulations(def.id)}
          />
        </div>
      </details>

      {groups.map(([group, list], groupIdx) => (
        <details
          key={group}
          className={styles.section}
          open={group !== 'Quality' && group !== 'Mouse'}
          data-tour={groupIdx === 0 ? 'visuals-params' : undefined}
        >
          <summary>{group}</summary>
          <div className={styles.sectionBody}>
            {list.map((p) => {
              const binding = store.midi.find((b) => b.sceneId === def.id && b.param === p.key)
              const learning = store.learning?.sceneId === def.id && store.learning.param === p.key
              return (
                <ParamControl
                  key={p.key}
                  param={p}
                  value={params[p.key]}
                  onChange={(v) => store.setParam(def.id, p.key, v)}
                  onAction={runAction}
                  binding={binding}
                  learning={learning}
                  onLearn={() => store.startLearn(def.id, p.key)}
                  onUnbind={() => {
                    if (learning) store.cancelLearn()
                    else store.removeBinding(def.id, p.key)
                  }}
                  modulated={modulatedKeys.has(p.key)}
                />
              )
            })}
          </div>
        </details>
      ))}

      <details className={styles.section}>
        <summary>Performance</summary>
        <div className={styles.sectionBody}>
          <SliderRow
            label="Resolution"
            hint={`${Math.round(store.performance.resolution * 100)}%`}
            min={0.25}
            max={1.5}
            step={0.05}
            value={store.performance.resolution}
            onChange={(v) => store.setPerformance({ resolution: v })}
          />
          <Select
            label="Frame rate cap"
            value={String(store.performance.fpsCap)}
            onChange={(e) => store.setPerformance({ fpsCap: Number(e.target.value) })}
          >
            {FPS_CAP_OPTIONS.map((rate) => (
              <option key={rate} value={String(rate)}>
                {rate} fps
              </option>
            ))}
            <option value="0">{displayRateLabel}</option>
          </Select>
          <p className={styles.hint}>
            Renderer: {backend ?? '—'}
            {backend === 'WebGL2' ? ' (WebGPU unavailable, using the fallback)' : ''}.
          </p>
        </div>
      </details>

      <details className={styles.section} data-tour="visuals-record">
        <summary>Record</summary>
        <div className={styles.sectionBody}>
          <Select
            label="Size"
            value={recordSize.id}
            onChange={(e) => store.setRecord({ sizeId: e.target.value })}
            disabled={recording !== null}
          >
            {VIDEO_SIZES.map((s) => (
              <option key={s.id} value={s.id}>
                {s.label}
              </option>
            ))}
          </Select>
          <Select
            label="Frame rate"
            value={String(store.record.fps)}
            onChange={(e) => store.setRecord({ fps: Number(e.target.value) })}
            disabled={recording !== null}
          >
            {RECORD_FPS_OPTIONS.map((rate) => (
              <option key={rate} value={String(rate)}>
                {rate} fps
              </option>
            ))}
            <option value="0">{displayRateLabel}</option>
          </Select>
          {recording ? (
            <HardwareButton
              label={`Stop and save (${formatTime(elapsed)})`}
              variant="danger"
              active
              fullWidth
              onClick={() => void stopRec()}
            />
          ) : (
            <HardwareButton
              label="Start recording"
              variant="accent"
              fullWidth
              onClick={() => void startRec()}
              disabled={!canRecord || status.kind !== 'running'}
            />
          )}
          <p className={styles.hint}>
            Records live at the chosen size with what you hear (rig + backing track). The preview
            keeps running, letterboxed to the recording shape.
            {store.record.fps > 0 && displayFps !== null && store.record.fps > displayFps
              ? ` Live capture is capped by your display refresh rate (~${displayFps} fps).`
              : ''}
          </p>
        </div>
      </details>

      <div className={styles.rowActions}>
        <HardwareButton
          label="Reset scene params"
          size="small"
          onClick={() => store.resetParams(def.id)}
        />
      </div>
    </>
  )

  const sceneList = (
    <SceneList
      sceneId={def.id}
      filter={sceneFilter}
      onFilter={setSceneFilter}
      onSelect={store.selectScene}
    />
  )

  return (
    <div
      className={`${styles.root} ${store.panelOpen ? '' : styles.panelClosed} ${store.listOpen ? '' : styles.listClosed}`}
    >
      {!isMobile && store.listOpen && (
        <div className={styles.sceneList} data-tour="visuals-scenes">
          {sceneList}
        </div>
      )}

      <div
        ref={stageRef}
        data-tour="visuals-stage"
        className={`${styles.stage} ${fullscreen && !chromeVisible ? styles.stageIdle : ''}`}
        onPointerMove={fullscreen ? poke : undefined}
      >
        <canvas
          ref={canvasRef}
          className={`${styles.canvas} ${recording ? styles.canvasFixed : ''}`}
          onPointerDown={onPointer('down')}
          onPointerMove={onPointer('move')}
          onPointerUp={onPointer('up')}
          onPointerCancel={onPointer('up')}
          onPointerLeave={onPointer('leave')}
        />
        {statusOverlay}
        <div className={`${styles.stageChrome} ${chromeVisible ? '' : styles.stageChromeHidden}`}>
          <div className={styles.stageBadges}>
            {backend && <span className={styles.badge}>{backend}</span>}
            {status.kind === 'running' && (
              <span className={styles.badge}>
                <span className={styles.liveDot} aria-hidden="true" />
                {fps} fps
              </span>
            )}
            {recording && (
              <span className={`${styles.badge} ${styles.badgeRec}`}>
                ● REC {formatTime(elapsed)} · {recordSize.width}×{recordSize.height}
              </span>
            )}
          </div>
          <div className={styles.stageButtons}>
            {recording ? (
              <HardwareButton
                label="Stop"
                size="small"
                variant="danger"
                active
                className={styles.stageButton}
                onClick={() => void stopRec()}
              />
            ) : (
              <HardwareButton
                label="● Rec"
                size="small"
                className={styles.stageButton}
                onClick={() => void startRec()}
                disabled={!canRecord || status.kind !== 'running'}
                title={
                  canRecord
                    ? `Record ${recordSize.label} (${recordFpsLabel})`
                    : 'Recording is not supported in this browser'
                }
              />
            )}
            {!isMobile && !fullscreen && (
              <HardwareButton
                label="List"
                size="small"
                className={styles.stageButton}
                active={store.listOpen}
                title={store.listOpen ? 'Hide the visuals list' : 'Show the visuals list'}
                onClick={() => store.setListOpen(!store.listOpen)}
              />
            )}
            {!isMobile && !fullscreen && (
              <HardwareButton
                label="Panel"
                size="small"
                className={styles.stageButton}
                active={store.panelOpen}
                title={store.panelOpen ? 'Hide the control panel' : 'Show the control panel'}
                onClick={() => store.setPanelOpen(!store.panelOpen)}
              />
            )}
            {isMobile && !fullscreen && (
              <>
                <HardwareButton
                  label="Visuals"
                  size="small"
                  className={styles.stageButton}
                  active={mobileSheet === 'visuals'}
                  title={mobileSheet === 'visuals' ? 'Hide visuals' : 'Show visuals'}
                  onClick={() => {
                    setMobileSheet((v) => (v === 'visuals' ? null : 'visuals'))
                    setMobileVisualsDetent('half')
                  }}
                />
                <HardwareButton
                  label="Controls"
                  size="small"
                  className={styles.stageButton}
                  active={mobileSheet === 'controls'}
                  title={mobileSheet === 'controls' ? 'Hide controls' : 'Show controls'}
                  onClick={() => {
                    setMobileSheet((v) => (v === 'controls' ? null : 'controls'))
                    setMobileDetent('half')
                  }}
                />
              </>
            )}
            <HardwareButton
              label={
                isMobile
                  ? fullscreen
                    ? 'Exit'
                    : 'Full'
                  : fullscreen
                    ? 'Exit fullscreen'
                    : 'Fullscreen'
              }
              ariaLabel={fullscreen ? 'Exit fullscreen' : 'Fullscreen'}
              size="small"
              className={styles.stageButton}
              onClick={toggleFullscreen}
            />
          </div>
        </div>
      </div>

      {!isMobile && store.panelOpen && (
        <aside className={styles.panel} aria-label={`${def.name} controls`}>
          {panelBody}
        </aside>
      )}

      {isMobile && (
        <>
          <BottomSheet
            open={active && mobileSheet === 'visuals' && !fullscreen}
            onClose={() => setMobileSheet(null)}
            title="Visuals"
            ariaLabel="Visuals"
            modal={false}
            detent={mobileVisualsDetent}
            onDetentChange={setMobileVisualsDetent}
            detents={['peek', 'half', 'full']}
          >
            <div className={styles.mobileSceneList}>{sceneList}</div>
          </BottomSheet>
          <BottomSheet
            open={active && mobileSheet === 'controls' && !fullscreen}
            onClose={() => setMobileSheet(null)}
            title={def.name}
            ariaLabel={`${def.name} controls`}
            modal={false}
            detent={mobileDetent}
            onDetentChange={setMobileDetent}
            detents={['peek', 'half', 'full']}
          >
            {panelBody}
          </BottomSheet>
        </>
      )}
    </div>
  )
}

function SliderRow({
  label,
  hint,
  min,
  max,
  step,
  value,
  onChange,
}: {
  label: string
  hint: string
  min: number
  max: number
  step: number
  value: number
  onChange: (v: number) => void
}) {
  return (
    <div className={styles.paramRow}>
      <span className={styles.paramLabel}>{label}</span>
      <span className={styles.sliderCell}>
        <input
          type="range"
          className={styles.slider}
          min={min}
          max={max}
          step={step}
          value={value}
          aria-label={label}
          onChange={(e) => onChange(Number(e.target.value))}
        />
        <span className={styles.paramValue}>{hint}</span>
      </span>
      <span />
    </div>
  )
}
