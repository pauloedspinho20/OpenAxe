import { describe, expect, it } from 'vitest'
import {
  CAMERA_WINDOW_HEADER_PX,
  CAMERA_WINDOW_MIN_WIDTH,
  cameraWindowHeight,
  clampCameraWindow,
  defaultCameraWindow,
} from './cameraWindowGeometry'

const desktop = { width: 1280, height: 800 }
const phone = { width: 375, height: 667 }
const wide = 16 / 9

describe('camera window geometry', () => {
  it('starts in the bottom-right corner, fully on screen', () => {
    const r = defaultCameraWindow(wide, desktop)
    expect(r.width).toBe(320)
    expect(r.x + r.width).toBeLessThanOrEqual(desktop.width)
    expect(r.y + cameraWindowHeight(r.width, wide)).toBeLessThanOrEqual(desktop.height)
    expect(r.x).toBeGreaterThan(desktop.width / 2)
    expect(r.y).toBeGreaterThan(desktop.height / 2)
  })

  it('starts top-right on a phone, clear of the bottom navigation', () => {
    const r = defaultCameraWindow(wide, phone, 44)
    expect(r.width).toBeGreaterThanOrEqual(CAMERA_WINDOW_MIN_WIDTH)
    expect(r.x + r.width).toBeLessThanOrEqual(phone.width - 8)
    expect(r.y).toBe(72)
  })

  it('counts a taller title bar when fitting the height', () => {
    const short = { width: 1280, height: 500 }
    const r = clampCameraWindow({ x: 0, y: 0, width: 5000 }, wide, short, 48)
    expect(cameraWindowHeight(r.width, wide, 48)).toBeLessThanOrEqual(short.height - 16)
  })

  it('pulls a window dragged off screen back in', () => {
    const r = clampCameraWindow({ x: -500, y: 5000, width: 300 }, wide, desktop)
    expect(r.x).toBe(8)
    expect(r.y + cameraWindowHeight(300, wide)).toBeLessThanOrEqual(desktop.height - 8)
  })

  it('keeps the width between the minimum and what fits', () => {
    expect(clampCameraWindow({ x: 0, y: 0, width: 10 }, wide, desktop).width).toBe(
      CAMERA_WINDOW_MIN_WIDTH,
    )
    expect(clampCameraWindow({ x: 0, y: 0, width: 5000 }, wide, desktop).width).toBe(
      desktop.width - 16,
    )
    // A short screen: the title bar plus the picture must fit its height.
    const short = { width: 1280, height: 500 }
    const big = clampCameraWindow({ x: 0, y: 0, width: 5000 }, wide, short)
    expect(big.width).toBe(Math.floor((short.height - 16 - CAMERA_WINDOW_HEADER_PX) * wide))
    expect(cameraWindowHeight(big.width, wide)).toBeLessThanOrEqual(short.height - 16)
    const tall = clampCameraWindow({ x: 0, y: 0, width: 5000 }, 3 / 4, phone)
    expect(tall.width).toBe(phone.width - 16)
  })
})
