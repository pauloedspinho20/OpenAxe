import { useEffect, useRef, useState, type MouseEvent, type ReactNode } from 'react'
import { cameraController } from '../../motion/cameraController'
import { buildFretOverlayLines, type NeckCalibration, type Point2D } from '../../motion/neckTracker'
import type { Point3D } from '../../motion/types'
import { getLatestMotionFrame, useMotionStore } from '../../state/motionStore'
import styles from './camera.module.css'

function drawPoints(
  ctx: CanvasRenderingContext2D,
  points: Point3D[] | null,
  width: number,
  height: number,
  color: string,
): void {
  if (!points) return
  ctx.fillStyle = color
  for (const pt of points) {
    ctx.beginPath()
    ctx.arc(pt.x * width, pt.y * height, 4, 0, Math.PI * 2)
    ctx.fill()
  }
}

function drawNeckOverlay(
  ctx: CanvasRenderingContext2D,
  cal: NeckCalibration | null,
  pendingCorners: readonly Point2D[],
  width: number,
  height: number,
): void {
  if (cal) {
    const lines = buildFretOverlayLines(cal)
    ctx.strokeStyle = 'rgba(56, 189, 248, 0.75)'
    ctx.lineWidth = 1.5
    for (const line of lines) {
      ctx.beginPath()
      ctx.moveTo(line.a.x * width, line.a.y * height)
      ctx.lineTo(line.b.x * width, line.b.y * height)
      ctx.stroke()
    }
  }
  if (pendingCorners.length > 0) {
    ctx.fillStyle = '#f59e0b'
    for (const pt of pendingCorners) {
      ctx.beginPath()
      ctx.arc(pt.x * width, pt.y * height, 6, 0, Math.PI * 2)
      ctx.fill()
    }
  }
}

const NO_CORNERS: readonly Point2D[] = []

export interface CameraPreviewProps {
  /** Fill the parent and letterbox the picture (fullscreen) instead of sizing to it. */
  fill?: boolean | undefined
  className?: string | undefined
  /** Shown in the corner while the camera is on. */
  badge?: ReactNode | undefined
  /** Neck marking: the click position, in picture coordinates (already un-mirrored). */
  onPick?: ((point: Point2D) => void) | undefined
  pendingCorners?: readonly Point2D[] | undefined
  /** Text over the picture while the camera is off. */
  offText?: string | undefined
  /** Told the picture's width / height once it is known. */
  onAspect?: ((aspect: number) => void) | undefined
}

/**
 * The live camera picture with the tracked points and the marked neck drawn
 * over it. Used by Settings → Camera and by the floating camera window; the
 * picture is never handed to VISUALS scenes or recordings (D6).
 */
export function CameraPreview({
  fill = false,
  className,
  badge,
  onPick,
  pendingCorners = NO_CORNERS,
  offText = 'Camera is off. Sit 0.6–1.5 m away facing the camera with even front light.',
  onAspect,
}: CameraPreviewProps) {
  const status = useMotionStore((s) => s.status)
  const mirrored = useMotionStore((s) => s.mirrored)
  const deviceId = useMotionStore((s) => s.deviceId)
  const neckCal = useMotionStore((s) => s.neckCalibrations[deviceId ?? 'default'] ?? null)

  // The picture's own shape: cropping it would shift the points drawn on it
  // and the neck corners clicked on it.
  const [aspect, setAspect] = useState(16 / 9)
  const videoRef = useRef<HTMLVideoElement | null>(null)
  const canvasRef = useRef<HTMLCanvasElement | null>(null)

  const running = status === 'running'
  const starting = status === 'starting'

  useEffect(() => {
    const el = videoRef.current
    if (!el) return
    cameraController.attachPreviewVideo(el)
    return () => cameraController.detachPreviewVideo(el)
  }, [status])

  useEffect(() => {
    if (status !== 'running') return
    let rafId = 0
    const render = () => {
      const canvas = canvasRef.current
      const ctx = canvas?.getContext('2d')
      if (canvas && ctx) {
        const w = canvas.width
        const h = canvas.height
        ctx.clearRect(0, 0, w, h)
        const frame = getLatestMotionFrame()
        drawNeckOverlay(ctx, neckCal, pendingCorners, w, h)
        drawPoints(ctx, frame.landmarks.frettingHand, w, h, '#38bdf8')
        drawPoints(ctx, frame.landmarks.pickingHand, w, h, '#f59e0b')
        if (frame.landmarks.headCenter)
          drawPoints(ctx, [frame.landmarks.headCenter], w, h, '#22c55e')
        if (frame.landmarks.shoulders)
          drawPoints(ctx, [...frame.landmarks.shoulders], w, h, '#a855f7')
      }
      rafId = requestAnimationFrame(render)
    }
    rafId = requestAnimationFrame(render)
    return () => cancelAnimationFrame(rafId)
  }, [status, neckCal, pendingCorners])

  const handleClick = (e: MouseEvent<HTMLCanvasElement>) => {
    if (!onPick) return
    const rect = e.currentTarget.getBoundingClientRect()
    let x = (e.clientX - rect.left) / Math.max(1, rect.width)
    const y = (e.clientY - rect.top) / Math.max(1, rect.height)
    if (mirrored) x = 1 - x
    onPick({ x, y })
  }

  const mediaClass = `${fill ? styles.previewContain : ''} ${mirrored ? styles.mirrored : ''}`
  return (
    <div
      className={`${fill ? styles.previewFill : styles.previewWrap} ${className ?? ''}`}
      style={fill ? undefined : { aspectRatio: aspect }}
    >
      <video
        ref={videoRef}
        className={`${styles.previewVideo} ${mediaClass}`}
        muted
        playsInline
        onLoadedMetadata={(e) => {
          const { videoWidth, videoHeight } = e.currentTarget
          if (videoWidth > 0 && videoHeight > 0) {
            setAspect(videoWidth / videoHeight)
            onAspect?.(videoWidth / videoHeight)
          }
        }}
        aria-label="Camera preview"
      />
      <canvas
        ref={canvasRef}
        width={640}
        height={Math.round(640 / aspect)}
        className={`${styles.previewCanvas} ${mediaClass}`}
        style={{ cursor: onPick ? 'crosshair' : 'default' }}
        onClick={handleClick}
        aria-hidden={!onPick}
      />
      {!running && (
        <div className={styles.previewPlaceholder}>
          <span>{starting ? 'Starting camera…' : offText}</span>
        </div>
      )}
      {running && badge != null && <div className={styles.overlayBadge}>{badge}</div>}
    </div>
  )
}
