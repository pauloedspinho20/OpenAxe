/**
 * Adapted from rauchg/vinyl (https://github.com/rauchg/vinyl)
 * Copyright (c) 2026 Guillermo Rauch, MIT License
 *
 * React wrapper for the WebGL2 vinyl turntable renderer, synchronized to OpenAxe's
 * backing-track playback without introducing an independent audio engine.
 */

import { useEffect, useRef } from 'react'

import { useMediaStore } from '../mediaStore'
import styles from '../MediaCenter.module.css'
import { createTurntableState, stepTurntableState } from './turntableTimeline'
import {
  ALPHA_REST,
  alphaForRadius,
  buildSyntheticRecord,
  progressForRadius,
  R_PROGRAM,
  R_PROGRAM_MIN,
  radiusForProgress,
  RPM33,
} from './vinyl/vinylGeometry'
import { VinylRenderer } from './vinyl/vinylRenderer'

export interface TurntableScene3DProps {
  title: string
  artist: string | undefined
  peaks: Float32Array | number[] | undefined
  cameraView: 'deck' | 'stylus'
  viewActive: boolean
  onWebGLFailed: () => void
}

const AZ0 = -0.5
const EL0 = 0.6
const STYLUS_ZOOM = 0.92
const DECK_ZOOM = 0

const clamp = (v: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, v))
const lerp = (a: number, b: number, t: number): number => a + (b - a) * t

function armSweepToAlpha(armSweep: number): number {
  if (armSweep <= 0.0005) return ALPHA_REST
  const outerAlpha = alphaForRadius(R_PROGRAM)
  if (armSweep < 0.22) {
    const t = clamp(armSweep / 0.22, 0, 1)
    const eased = t * t * (3 - 2 * t)
    return lerp(ALPHA_REST, outerAlpha, eased)
  }
  const trackProgress = clamp((armSweep - 0.22) / 0.78, 0, 1)
  return alphaForRadius(radiusForProgress(trackProgress))
}

export default function TurntableScene3D({
  title,
  artist,
  peaks,
  cameraView,
  viewActive,
  onWebGLFailed,
}: TurntableScene3DProps) {
  const stageRef = useRef<HTMLDivElement>(null)
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const rendererRef = useRef<VinylRenderer | null>(null)
  const wakeRef = useRef<() => void>(() => {})

  const viewActiveRef = useRef(viewActive)
  viewActiveRef.current = viewActive

  const cameraViewRef = useRef(cameraView)
  cameraViewRef.current = cameraView

  const onFailedRef = useRef(onWebGLFailed)
  onFailedRef.current = onWebGLFailed

  const camRef = useRef({
    az: AZ0,
    el: EL0,
    zoom: DECK_ZOOM,
    zoomTarget: DECK_ZOOM,
    resetting: false,
    mode: null as null | 'orbit' | 'arm',
    lastX: 0,
    lastY: 0,
    moved: 0,
    armAl: ALPHA_REST,
    curAl: ALPHA_REST,
  })

  // Smoothly transition camera target when switching Deck <-> Stylus view.
  useEffect(() => {
    const cam = camRef.current
    cam.zoomTarget = cameraView === 'stylus' ? STYLUS_ZOOM : DECK_ZOOM
    if (cameraView === 'deck') {
      cam.resetting = true
    }
    wakeRef.current()
  }, [cameraView])

  useEffect(() => {
    const canvas = canvasRef.current
    const container = stageRef.current
    if (!canvas || !container) return

    let renderer: VinylRenderer
    try {
      renderer = new VinylRenderer(canvas)
    } catch {
      onFailedRef.current()
      return
    }
    rendererRef.current = renderer

    const handleContextLost = (e: Event) => {
      e.preventDefault()
      onFailedRef.current()
    }
    canvas.addEventListener('webglcontextlost', handleContextLost)

    // Initial record press from current track metadata.
    let lastDuration = useMediaStore.getState().duration
    const initial = buildSyntheticRecord(title, artist, peaks, lastDuration)
    renderer.setRecord(initial.rec, initial.vis)

    let animState = createTurntableState()
    let rafId = 0
    let lastTime = performance.now()
    let disposed = false

    const renderFrame = (now: number) => {
      rafId = 0
      if (disposed) return

      const dt = Math.min(0.05, Math.max(0.001, (now - lastTime) / 1000))
      lastTime = now

      const media = useMediaStore.getState()
      if (Math.abs(media.duration - lastDuration) > 0.5) {
        lastDuration = media.duration
        const nextRec = buildSyntheticRecord(title, artist, peaks, lastDuration)
        renderer.setRecord(nextRec.rec, nextRec.vis)
      }

      animState = stepTurntableState(
        animState,
        {
          playing: media.playing,
          position: media.position,
          duration: media.duration,
          speed: media.practice.speed,
          semitones: media.practice.semitones,
          meter: media.meter,
          loopStart: media.practice.loopStart,
          loopEnd: media.practice.loopEnd,
          loopEnabled: media.practice.loopEnabled,
        },
        dt,
      )

      const cam = camRef.current
      const kCam = 1 - Math.exp(-10 * dt)
      cam.zoom += (cam.zoomTarget - cam.zoom) * kCam
      if (cam.resetting) {
        cam.az += (AZ0 - cam.az) * kCam
        cam.el += (EL0 - cam.el) * kCam
        if (Math.abs(cam.az - AZ0) < 0.0015 && Math.abs(cam.el - EL0) < 0.0015) {
          cam.az = AZ0
          cam.el = EL0
          cam.resetting = false
        }
      }

      const al = cam.mode === 'arm' ? cam.armAl : armSweepToAlpha(animState.armSweep)
      cam.curAl = al
      const zt = cam.mode === 'arm' ? 0.006 : (1 - animState.armDrop) * 0.008

      let loopOuter = 0
      let loopInner = 0
      let loopEnabled = false
      if (
        media.practice.loopEnabled &&
        media.practice.loopStart != null &&
        media.practice.loopEnd != null &&
        media.duration > 0 &&
        media.practice.loopEnd > media.practice.loopStart
      ) {
        loopEnabled = true
        loopOuter = radiusForProgress(media.practice.loopStart / media.duration)
        loopInner = radiusForProgress(media.practice.loopEnd / media.duration)
      }

      renderer.draw({
        thp: animState.spinAngle,
        al,
        zt,
        zoom: cam.zoom,
        az: cam.az,
        el: cam.el,
        motor: media.playing || animState.spinVelocity > 0.05,
        rpm: RPM33 * media.practice.speed,
        speed: media.practice.speed,
        loopOuter,
        loopInner,
        loopEnabled,
      })

      const camSettled =
        Math.abs(cam.zoomTarget - cam.zoom) < 0.001 && !cam.resetting && cam.mode === null
      const shouldRun =
        viewActiveRef.current &&
        !document.hidden &&
        (!animState.settled || !camSettled || media.playing)

      if (shouldRun) {
        rafId = requestAnimationFrame(renderFrame)
      }
    }

    const wake = () => {
      if (disposed || !viewActiveRef.current || document.hidden) return
      if (rafId === 0) {
        lastTime = performance.now()
        rafId = requestAnimationFrame(renderFrame)
      }
    }
    wakeRef.current = wake

    const onPointerDown = (e: PointerEvent) => {
      if (e.button !== 0) return
      const cam = camRef.current
      const p = renderer.pick(e.clientX, e.clientY, 0.008)
      const media = useMediaStore.getState()
      const hitArm = p != null && media.duration > 0 && renderer.armDistance(p, cam.curAl) < 0.026
      cam.mode = hitArm ? 'arm' : 'orbit'
      if (cam.mode === 'arm') {
        cam.armAl = cam.curAl
      } else {
        cam.resetting = false
      }
      cam.lastX = e.clientX
      cam.lastY = e.clientY
      cam.moved = 0
      canvas.setPointerCapture(e.pointerId)
      wake()
    }

    const onPointerMove = (e: PointerEvent) => {
      const cam = camRef.current
      if (!cam.mode) return
      const dx = e.clientX - cam.lastX
      const dy = e.clientY - cam.lastY
      cam.moved += Math.hypot(dx, dy)
      cam.lastX = e.clientX
      cam.lastY = e.clientY

      if (cam.mode === 'arm') {
        const p = renderer.pick(e.clientX, e.clientY, 0)
        if (p) {
          const r = clamp(Math.hypot(p[0], p[1]), R_PROGRAM_MIN, R_PROGRAM)
          cam.armAl = alphaForRadius(r)
          const media = useMediaStore.getState()
          if (media.duration > 0) {
            media.seek(progressForRadius(r) * media.duration)
          }
        }
      } else {
        cam.az -= dx * 0.006
        cam.el = clamp(cam.el + dy * 0.006, 0.12, 1.48)
      }
      wake()
    }

    const onPointerUp = (e: PointerEvent) => {
      const cam = camRef.current
      if (!cam.mode) return
      const wasOrbit = cam.mode === 'orbit'
      const moved = cam.moved
      cam.mode = null
      if (canvas.hasPointerCapture(e.pointerId)) {
        canvas.releasePointerCapture(e.pointerId)
      }
      if (wasOrbit && moved < 5) {
        const p = renderer.pick(e.clientX, e.clientY, 0)
        const media = useMediaStore.getState()
        if (p && media.duration > 0) {
          const r = Math.hypot(p[0], p[1])
          if (r >= R_PROGRAM_MIN && r <= R_PROGRAM) {
            media.seek(progressForRadius(r) * media.duration)
          }
        }
      }
      wake()
    }

    const onWheel = (e: WheelEvent) => {
      e.preventDefault()
      const cam = camRef.current
      cam.zoomTarget = clamp(cam.zoomTarget - e.deltaY * 0.0014, -0.8, 0.96)
      wake()
    }

    const onDoubleClick = () => {
      const cam = camRef.current
      cam.resetting = true
      cam.zoomTarget = cameraViewRef.current === 'stylus' ? STYLUS_ZOOM : DECK_ZOOM
      wake()
    }

    canvas.addEventListener('pointerdown', onPointerDown)
    canvas.addEventListener('pointermove', onPointerMove)
    canvas.addEventListener('pointerup', onPointerUp)
    canvas.addEventListener('pointercancel', onPointerUp)
    canvas.addEventListener('wheel', onWheel, { passive: false })
    canvas.addEventListener('dblclick', onDoubleClick)

    const resizeObserver = new ResizeObserver(() => wake())
    resizeObserver.observe(container)

    const unsubStore = useMediaStore.subscribe(() => wake())
    const onVisibility = () => {
      if (!document.hidden) wake()
    }
    document.addEventListener('visibilitychange', onVisibility)

    wake()

    return () => {
      disposed = true
      wakeRef.current = () => {}
      if (rafId !== 0) cancelAnimationFrame(rafId)
      resizeObserver.disconnect()
      unsubStore()
      document.removeEventListener('visibilitychange', onVisibility)
      canvas.removeEventListener('pointerdown', onPointerDown)
      canvas.removeEventListener('pointermove', onPointerMove)
      canvas.removeEventListener('pointerup', onPointerUp)
      canvas.removeEventListener('pointercancel', onPointerUp)
      canvas.removeEventListener('wheel', onWheel)
      canvas.removeEventListener('dblclick', onDoubleClick)
      canvas.removeEventListener('webglcontextlost', handleContextLost)
      rendererRef.current = null
      renderer.dispose()
    }
  }, [])

  // Update the pressed vinyl grooves & label whenever the loaded track changes.
  useEffect(() => {
    const renderer = rendererRef.current
    if (!renderer) return
    const dur = useMediaStore.getState().duration
    const { rec, vis } = buildSyntheticRecord(title, artist, peaks, dur)
    renderer.setRecord(rec, vis)
    wakeRef.current()
  }, [title, artist, peaks])

  // Re-wake loop when PLAYER view becomes active again.
  useEffect(() => {
    if (viewActive) wakeRef.current()
  }, [viewActive])

  return (
    <div ref={stageRef} className={styles.turntableStage}>
      <canvas
        ref={canvasRef}
        className={styles.turntableCanvas}
        aria-label={`3D vinyl turntable playing ${title}`}
      />
    </div>
  )
}
