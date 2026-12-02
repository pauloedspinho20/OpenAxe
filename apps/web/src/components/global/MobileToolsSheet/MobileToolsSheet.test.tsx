// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen } from '@testing-library/react'
import { MobileToolsSheet } from './MobileToolsSheet'

function renderSheet(overrides: Partial<React.ComponentProps<typeof MobileToolsSheet>> = {}) {
  const props: React.ComponentProps<typeof MobileToolsSheet> = {
    open: true,
    onClose: vi.fn(),
    theme: 'dark',
    onThemeChange: vi.fn(),
    context: null,
    midiConnected: false,
    midiStatusTitle: 'MIDI not enabled',
    onOpenSettings: vi.fn(),
    onOpenMidi: vi.fn(),
    onOpenHelp: vi.fn(),
    onOpenAbout: vi.fn(),
    ...overrides,
  }
  return { ...render(<MobileToolsSheet {...props} />), props }
}

describe('MobileToolsSheet', () => {
  it('renders nothing when closed', () => {
    renderSheet({ open: false })
    expect(screen.queryByRole('dialog', { name: 'Tools & settings' })).not.toBeInTheDocument()
  })

  it('exposes theme, settings, MIDI, and about controls when open without Tempo', () => {
    const { props } = renderSheet()
    expect(screen.getByRole('dialog', { name: 'Tools & settings' })).toBeInTheDocument()
    expect(screen.queryByRole('group', { name: 'Tempo' })).not.toBeInTheDocument()

    fireEvent.click(screen.getByRole('switch', { name: 'Theme' }))
    expect(props.onThemeChange).toHaveBeenCalledWith('light')

    fireEvent.click(screen.getByRole('button', { name: 'Settings' }))
    expect(props.onClose).toHaveBeenCalledTimes(1)
    expect(props.onOpenSettings).toHaveBeenCalledTimes(1)

    fireEvent.click(screen.getByRole('button', { name: 'MIDI' }))
    expect(props.onClose).toHaveBeenCalledTimes(2)
    expect(props.onOpenMidi).toHaveBeenCalledTimes(1)

    fireEvent.click(screen.getByRole('button', { name: 'Help & Tours' }))
    expect(props.onClose).toHaveBeenCalledTimes(3)
    expect(props.onOpenHelp).toHaveBeenCalledTimes(1)

    fireEvent.click(screen.getByRole('button', { name: 'About OpenAxe' }))
    expect(props.onClose).toHaveBeenCalledTimes(4)
    expect(props.onOpenAbout).toHaveBeenCalledTimes(1)
  })

  it('closes on backdrop click and Escape key', () => {
    const { props } = renderSheet()
    const backdrop = screen.getByRole('presentation')

    fireEvent.click(backdrop)
    expect(props.onClose).toHaveBeenCalledTimes(1)

    fireEvent.keyDown(window, { key: 'Escape' })
    expect(props.onClose).toHaveBeenCalledTimes(2)
  })
})
