import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { cameraController } from '../../motion/cameraController'
import { useMotionStore } from '../../state/motionStore'
import { useSettingsStore } from '../../state/settingsStore'
import { useAppShortcuts } from '../../shortcuts/useAppShortcuts'
import { CameraControl } from './CameraControl'

vi.mock('../../motion/cameraController', () => ({
  isCameraSupported: () => true,
  cameraController: {
    start: vi.fn(() => Promise.resolve(true)),
    stop: vi.fn(),
    refreshDevices: vi.fn(() => Promise.resolve()),
    selectDevice: vi.fn(),
  },
}))

const button = () => screen.getByRole('button', { name: 'Camera' })
const menu = () => screen.queryByRole('dialog', { name: 'Camera options' })

describe('header camera button', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    useMotionStore.setState({ status: 'off', rigArmed: false, windowEnabled: true })
    useSettingsStore.setState({ open: false, settingsTab: 'audio' })
  })
  afterEach(cleanup)

  it('turns the camera on, and off again', () => {
    const { rerender } = render(<CameraControl />)
    fireEvent.click(button())
    expect(cameraController.start).toHaveBeenCalledTimes(1)
    useMotionStore.setState({ status: 'running' })
    rerender(<CameraControl />)
    fireEvent.click(button())
    expect(cameraController.stop).toHaveBeenCalledTimes(1)
  })

  it('turns on and off with the V key', () => {
    function App() {
      useAppShortcuts({
        activeView: 'visuals',
        views: ['rig', 'visuals'],
        selectView: () => {},
        isPluginShell: false,
        enabled: true,
      })
      return <CameraControl />
    }
    render(<App />)
    fireEvent.keyDown(window, { key: 'v' })
    expect(cameraController.start).toHaveBeenCalledTimes(1)
    act(() => useMotionStore.setState({ status: 'running' }))
    fireEvent.keyDown(window, { key: 'v' })
    expect(cameraController.stop).toHaveBeenCalledTimes(1)
  })

  it('opens options on right-click without toggling, and closes on Escape', () => {
    render(<CameraControl />)
    fireEvent.contextMenu(button(), { clientX: 40, clientY: 40 })
    expect(menu()).toBeInTheDocument()
    expect(cameraController.start).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('switch', { name: 'Control the rig' }))
    expect(useMotionStore.getState().rigArmed).toBe(true)
    fireEvent.keyDown(document, { key: 'Escape' })
    expect(menu()).toBeNull()
  })

  it('turns the floating camera window off and on from the menu', () => {
    render(<CameraControl />)
    fireEvent.contextMenu(button(), { clientX: 40, clientY: 40 })
    const toggle = screen.getByRole('switch', { name: 'Show camera window' })
    expect(toggle).toBeChecked()
    fireEvent.click(toggle)
    expect(useMotionStore.getState().windowEnabled).toBe(false)
    fireEvent.click(toggle)
    expect(useMotionStore.getState().windowEnabled).toBe(true)
  })

  it('leads to Settings → Camera', () => {
    render(<CameraControl />)
    fireEvent.contextMenu(button(), { clientX: 40, clientY: 40 })
    fireEvent.click(screen.getByRole('button', { name: 'Camera settings' }))
    expect(menu()).toBeNull()
    expect(useSettingsStore.getState()).toMatchObject({ open: true, settingsTab: 'camera' })
  })
})
