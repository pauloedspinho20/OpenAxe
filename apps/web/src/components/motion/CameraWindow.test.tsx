import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { useMotionStore } from '../../state/motionStore'
import { useSettingsStore } from '../../state/settingsStore'
import { CameraWindow } from './CameraWindow'

vi.mock('../../motion/cameraController', () => ({
  isCameraSupported: () => true,
  cameraController: {
    attachPreviewVideo: vi.fn(),
    detachPreviewVideo: vi.fn(),
  },
}))

const win = () => screen.queryByRole('region', { name: 'Camera window' })

describe('floating camera window', () => {
  beforeAll(() => {
    // jsdom draws nothing; the overlay loop just skips a missing context.
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null)
  })
  beforeEach(() => {
    useMotionStore.setState({ status: 'off', windowEnabled: true, windowRect: null, fps: 0 })
    useSettingsStore.setState({ open: false, settingsTab: 'audio' })
  })
  afterEach(cleanup)

  it('shows only while the camera is on and the window is enabled', () => {
    render(<CameraWindow />)
    expect(win()).toBeNull()
    act(() => useMotionStore.setState({ status: 'running', fps: 24 }))
    expect(win()).toBeInTheDocument()
    expect(screen.getByText('24 fps')).toBeInTheDocument()
    act(() => useMotionStore.setState({ windowEnabled: false }))
    expect(win()).toBeNull()
  })

  it('steps aside while Settings → Camera shows the same picture', () => {
    useMotionStore.setState({ status: 'running' })
    render(<CameraWindow />)
    act(() => useSettingsStore.setState({ open: true, settingsTab: 'camera' }))
    expect(win()).toBeNull()
    act(() => useSettingsStore.setState({ settingsTab: 'midi' }))
    expect(win()).toBeInTheDocument()
  })

  it('close turns the window option off and leaves the camera on', () => {
    useMotionStore.setState({ status: 'running' })
    render(<CameraWindow />)
    fireEvent.click(screen.getByRole('button', { name: 'Close the camera window' }))
    expect(useMotionStore.getState()).toMatchObject({ windowEnabled: false, status: 'running' })
    expect(win()).toBeNull()
  })

  it('moves and resizes with the keyboard and remembers where it was left', () => {
    useMotionStore.setState({ status: 'running', windowRect: { x: 100, y: 100, width: 300 } })
    render(<CameraWindow />)
    fireEvent.keyDown(screen.getByRole('button', { name: /Move the camera window/ }), {
      key: 'ArrowRight',
    })
    expect(useMotionStore.getState().windowRect).toEqual({ x: 116, y: 100, width: 300 })
    fireEvent.keyDown(screen.getByRole('button', { name: /Resize the camera window/ }), {
      key: 'ArrowLeft',
    })
    expect(useMotionStore.getState().windowRect).toEqual({ x: 116, y: 100, width: 284 })
    expect(win()).toHaveStyle({ left: '116px', top: '100px', width: '284px' })
  })

  it('drags by the title bar', () => {
    useMotionStore.setState({ status: 'running', windowRect: { x: 100, y: 100, width: 300 } })
    render(<CameraWindow />)
    const bar = screen.getByRole('button', { name: /Move the camera window/ }).parentElement!
    fireEvent.pointerDown(bar, { pointerId: 1, button: 0, clientX: 150, clientY: 110 })
    fireEvent.pointerMove(bar, { pointerId: 1, clientX: 190, clientY: 160 })
    fireEvent.pointerUp(bar, { pointerId: 1, clientX: 190, clientY: 160 })
    expect(useMotionStore.getState().windowRect).toEqual({ x: 140, y: 150, width: 300 })
  })

  it('fills the page when the browser has no fullscreen, and Escape leaves it', () => {
    useMotionStore.setState({ status: 'running' })
    render(<CameraWindow />)
    fireEvent.click(screen.getByRole('button', { name: 'Fullscreen' }))
    expect(win()).toHaveAttribute('data-fullscreen', 'page')
    expect(screen.queryByRole('button', { name: /Resize/ })).toBeNull()
    fireEvent.keyDown(window, { key: 'Escape' })
    expect(win()).not.toHaveAttribute('data-fullscreen')
  })
})
