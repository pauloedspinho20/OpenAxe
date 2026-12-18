import type { CameraWindowRect } from '../../state/motionStore'

/** Height of the window's title bar, in CSS pixels; touch screens make it taller. */
export const CAMERA_WINDOW_HEADER_PX = 32
export const CAMERA_WINDOW_MIN_WIDTH = 160
const DEFAULT_WIDTH = 320
/** Gap kept between the window and the edges of the screen. */
const MARGIN = 8
/** Below this width the app has a bottom navigation bar to keep clear of. */
const NARROW_PX = 768
/** Clears the app header on a narrow screen. */
const NARROW_TOP_PX = 72

export interface Viewport {
  width: number
  height: number
}

/** Height of the whole window for a width: the title bar plus the picture. */
export function cameraWindowHeight(
  width: number,
  aspect: number,
  headerPx = CAMERA_WINDOW_HEADER_PX,
): number {
  return headerPx + width / aspect
}

/**
 * Keeps the window on screen: no wider or taller than the viewport, never
 * smaller than the minimum, and with every edge inside the viewport.
 */
export function clampCameraWindow(
  rect: CameraWindowRect,
  aspect: number,
  viewport: Viewport,
  headerPx = CAMERA_WINDOW_HEADER_PX,
): CameraWindowRect {
  const maxByWidth = viewport.width - MARGIN * 2
  const maxByHeight = (viewport.height - MARGIN * 2 - headerPx) * aspect
  const max = Math.max(CAMERA_WINDOW_MIN_WIDTH, Math.min(maxByWidth, maxByHeight))
  const width = Math.floor(Math.min(max, Math.max(CAMERA_WINDOW_MIN_WIDTH, rect.width)))
  const height = cameraWindowHeight(width, aspect, headerPx)
  const x = Math.round(Math.min(Math.max(MARGIN, rect.x), viewport.width - width - MARGIN))
  const y = Math.round(Math.min(Math.max(MARGIN, rect.y), viewport.height - height - MARGIN))
  return { x: Math.max(0, x), y: Math.max(0, y), width }
}

/**
 * First placement: the bottom-right corner, or on a narrow screen the top
 * right under the header, clear of the bottom navigation.
 */
export function defaultCameraWindow(
  aspect: number,
  viewport: Viewport,
  headerPx = CAMERA_WINDOW_HEADER_PX,
): CameraWindowRect {
  const narrow = viewport.width < NARROW_PX
  const width = narrow
    ? Math.round(viewport.width * 0.5)
    : Math.min(DEFAULT_WIDTH, Math.round(viewport.width * 0.4))
  const height = cameraWindowHeight(width, aspect, headerPx)
  return clampCameraWindow(
    {
      x: viewport.width - width - 16,
      y: narrow ? NARROW_TOP_PX : viewport.height - height - 16,
      width,
    },
    aspect,
    viewport,
    headerPx,
  )
}
