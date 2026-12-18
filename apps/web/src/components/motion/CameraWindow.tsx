import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent,
  type PointerEvent,
} from 'react'
import { createPortal } from 'react-dom'
import { CloseIcon, ExitFullscreenIcon, FullscreenIcon, HardwareButton } from '@openaxe/ui'
import { FRAMING_HINT_TEXT } from '../../motion/framing'
import { getShellKind } from '../../native/openaxe'
import { useMotionStore, type CameraWindowRect } from '../../state/motionStore'
import { useSettingsStore } from '../../state/settingsStore'
import { CameraPreview } from './CameraPreview'
import {
  CAMERA_WINDOW_HEADER_PX,
  clampCameraWindow,
  defaultCameraWindow,
} from './cameraWindowGeometry'
import styles from './CameraWindow.module.css'

const KEY_STEP_PX = 16

function viewport() {
  return { width: window.innerWidth, height: window.innerHeight }
}

type Gesture =
  | { kind: 'move'; pointerId: number; startX: number; startY: number; from: CameraWindowRect }
  | { kind: 'resize'; pointerId: number; startX: number; startY: number; from: CameraWindowRect }

/**
 * Floating camera window: the same picture as Settings → Camera, shown over
 * every view while the camera is on. Drag the title bar to move it, the
 * corner to resize it, double-click or the button for fullscreen. Opens with
 * the header camera button; the option is in its right-click menu. Hidden
 * while Settings → Camera is open, which shows the same picture.
 */
export function CameraWindow() {
  const status = useMotionStore((s) => s.status)
  const enabled = useMotionStore((s) => s.windowEnabled)
  // Settings → Camera shows the same picture; one is enough.
  const inSettings = useSettingsStore((s) => s.open && s.settingsTab === 'camera')
  if (getShellKind() === 'plugin') return null
  if (!enabled || inSettings || (status !== 'running' && status !== 'starting')) return null
  return createPortal(<CameraWindowBody />, document.body)
}

function CameraWindowBody() {
  const savedRect = useMotionStore((s) => s.windowRect)
  const setWindowRect = useMotionStore((s) => s.setWindowRect)
  const setWindowEnabled = useMotionStore((s) => s.setWindowEnabled)
  const fps = useMotionStore((s) => s.fps)
  const running = useMotionStore((s) => s.status === 'running')
  const hint = useMotionStore((s) =>
    s.framingHint && s.framingHint !== 'good' ? s.framingHint : null,
  )

  const rootRef = useRef<HTMLElement | null>(null)
  const gesture = useRef<Gesture | null>(null)
  const headerRef = useRef<HTMLElement | null>(null)
  const [aspect, setAspect] = useState(16 / 9)
  // Touch screens get bigger buttons, so the title bar is measured.
  const [headerPx, setHeaderPx] = useState(CAMERA_WINDOW_HEADER_PX)
  const placedByDefault = useRef(!savedRect)
  const [rect, setRect] = useState<CameraWindowRect>(() =>
    savedRect
      ? clampCameraWindow(savedRect, 16 / 9, viewport())
      : defaultCameraWindow(16 / 9, viewport()),
  )
  // The latest position, for the end of a drag.
  const rectRef = useRef(rect)
  // `native` is the browser's fullscreen; without it (iOS Safari) the window
  // fills the page instead.
  const [fullscreen, setFullscreen] = useState<null | 'native' | 'page'>(null)

  const commit = useCallback(
    (next: CameraWindowRect) => {
      placedByDefault.current = false
      const clamped = clampCameraWindow(next, aspect, viewport(), headerPx)
      rectRef.current = clamped
      setRect(clamped)
      return clamped
    },
    [aspect, headerPx],
  )

  useLayoutEffect(() => {
    const h = headerRef.current?.offsetHeight
    if (h) setHeaderPx(h)
  }, [])

  // The picture's shape is known once it plays, and the screen can change size.
  // Until it is moved, the first placement follows the real picture and title bar.
  useEffect(() => {
    const fit = (r: CameraWindowRect) => {
      const next = placedByDefault.current
        ? defaultCameraWindow(aspect, viewport(), headerPx)
        : clampCameraWindow(r, aspect, viewport(), headerPx)
      rectRef.current = next
      return next
    }
    setRect(fit)
    const onResize = () => setRect(fit)
    window.addEventListener('resize', onResize)
    return () => window.removeEventListener('resize', onResize)
  }, [aspect, headerPx])

  useEffect(() => {
    const onChange = () => {
      if (document.fullscreenElement !== rootRef.current) {
        setFullscreen((f) => (f === 'native' ? null : f))
      }
    }
    document.addEventListener('fullscreenchange', onChange)
    return () => document.removeEventListener('fullscreenchange', onChange)
  }, [])

  // Leaving the page's fullscreen with Escape, as the browser's does.
  useEffect(() => {
    if (fullscreen !== 'page') return
    const onKey = (e: globalThis.KeyboardEvent) => {
      if (e.key === 'Escape') setFullscreen(null)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [fullscreen])

  // Closing the window (or turning the camera off) leaves the browser's fullscreen.
  useEffect(
    () => () => {
      if (document.fullscreenElement && document.fullscreenElement === rootRef.current) {
        void document.exitFullscreen?.().catch(() => {})
      }
    },
    [],
  )

  const toggleFullscreen = () => {
    if (fullscreen === 'native') {
      void document.exitFullscreen?.().catch(() => {})
      return
    }
    if (fullscreen === 'page') {
      setFullscreen(null)
      return
    }
    const el = rootRef.current
    if (el && typeof el.requestFullscreen === 'function' && document.fullscreenEnabled !== false) {
      el.requestFullscreen()
        .then(() => setFullscreen('native'))
        .catch(() => setFullscreen('page'))
    } else {
      setFullscreen('page')
    }
  }

  const startGesture = (kind: Gesture['kind'], e: PointerEvent<HTMLElement>) => {
    if (fullscreen || e.button !== 0) return
    e.preventDefault()
    e.currentTarget.setPointerCapture?.(e.pointerId)
    gesture.current = {
      kind,
      pointerId: e.pointerId,
      startX: e.clientX,
      startY: e.clientY,
      from: rect,
    }
  }

  const onPointerMove = (e: PointerEvent<HTMLElement>) => {
    const g = gesture.current
    if (!g || g.pointerId !== e.pointerId) return
    const dx = e.clientX - g.startX
    const dy = e.clientY - g.startY
    if (g.kind === 'move') {
      commit({ ...g.from, x: g.from.x + dx, y: g.from.y + dy })
    } else {
      // Follow whichever way the corner moved further; the picture keeps its shape.
      const grow = Math.abs(dx) >= Math.abs(dy * aspect) ? dx : dy * aspect
      commit({ ...g.from, width: g.from.width + grow })
    }
  }

  const endGesture = (e: PointerEvent<HTMLElement>) => {
    const g = gesture.current
    if (!g || g.pointerId !== e.pointerId) return
    gesture.current = null
    e.currentTarget.releasePointerCapture?.(e.pointerId)
    setWindowRect(rectRef.current)
  }

  const onMoveKey = (e: KeyboardEvent<HTMLElement>) => {
    const step = e.shiftKey ? KEY_STEP_PX * 4 : KEY_STEP_PX
    const delta: Record<string, [number, number]> = {
      ArrowLeft: [-step, 0],
      ArrowRight: [step, 0],
      ArrowUp: [0, -step],
      ArrowDown: [0, step],
    }
    const d = delta[e.key]
    if (!d) return
    e.preventDefault()
    setWindowRect(commit({ ...rect, x: rect.x + d[0], y: rect.y + d[1] }))
  }

  const onResizeKey = (e: KeyboardEvent<HTMLElement>) => {
    const step = e.shiftKey ? KEY_STEP_PX * 4 : KEY_STEP_PX
    const grow =
      e.key === 'ArrowRight' || e.key === 'ArrowDown'
        ? step
        : e.key === 'ArrowLeft' || e.key === 'ArrowUp'
          ? -step
          : 0
    if (!grow) return
    e.preventDefault()
    setWindowRect(commit({ ...rect, width: rect.width + grow }))
  }

  const isFull = fullscreen !== null
  return (
    <section
      ref={rootRef}
      aria-label="Camera window"
      data-tour="camera-window"
      className={`${styles.window} ${isFull ? styles.full : ''}`}
      style={isFull ? undefined : { left: rect.x, top: rect.y, width: rect.width }}
      data-fullscreen={fullscreen ?? undefined}
    >
      <header
        ref={headerRef}
        className={styles.header}
        style={{ minHeight: CAMERA_WINDOW_HEADER_PX }}
        onPointerDown={(e) => {
          if ((e.target as HTMLElement).closest('[data-no-drag]')) return
          startGesture('move', e)
        }}
        onPointerMove={onPointerMove}
        onPointerUp={endGesture}
        onPointerCancel={endGesture}
        onDoubleClick={(e) => {
          if (!(e.target as HTMLElement).closest('[data-no-drag]')) toggleFullscreen()
        }}
      >
        <button
          type="button"
          className={styles.grip}
          aria-label="Move the camera window (arrow keys)"
          title={isFull ? undefined : 'Drag to move · double-click for fullscreen'}
          onKeyDown={onMoveKey}
          disabled={isFull}
        >
          <span className={`label ${styles.title}`}>Camera</span>
          <span className={styles.fps}>{running ? `${fps} fps` : 'Starting…'}</span>
        </button>
        <span className={styles.actions} data-no-drag>
          <HardwareButton
            size="small"
            iconOnly
            label={isFull ? 'Exit fullscreen' : 'Fullscreen'}
            title={isFull ? 'Exit fullscreen (Esc)' : 'Fullscreen'}
            icon={isFull ? <ExitFullscreenIcon size={14} /> : <FullscreenIcon size={14} />}
            onClick={toggleFullscreen}
          />
          <HardwareButton
            size="small"
            iconOnly
            label="Close the camera window"
            title="Close. The camera stays on; the camera button's menu brings the window back."
            icon={<CloseIcon size={12} />}
            onClick={() => setWindowEnabled(false)}
          />
        </span>
      </header>
      <div className={styles.body}>
        <CameraPreview
          fill={isFull}
          className={isFull ? undefined : styles.preview}
          onAspect={setAspect}
          badge={hint ? FRAMING_HINT_TEXT[hint] : null}
        />
      </div>
      {!isFull && (
        <button
          type="button"
          className={styles.resize}
          aria-label="Resize the camera window (arrow keys)"
          title="Drag to resize"
          onPointerDown={(e) => startGesture('resize', e)}
          onPointerMove={onPointerMove}
          onPointerUp={endGesture}
          onPointerCancel={endGesture}
          onKeyDown={onResizeKey}
        />
      )}
    </section>
  )
}
