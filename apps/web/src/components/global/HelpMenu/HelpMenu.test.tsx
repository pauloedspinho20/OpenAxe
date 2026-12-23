// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen } from '@testing-library/react'
import { HelpMenu, HelpSheet } from './HelpMenu'
import { useTourStore } from '../../../onboarding/tourStore'
import { SHORTCUTS } from '../../../shortcuts/shortcuts'
import * as tourRunner from '../../../onboarding/tourRunner'

describe('HelpMenu & HelpSheet', () => {
  beforeEach(() => {
    localStorage.clear()
    useTourStore.getState().reloadProgress()
    vi.restoreAllMocks()
  })

  it('renders the contextual view tour based on activeView and launches it', () => {
    const startSpy = vi.spyOn(tourRunner, 'startTour').mockResolvedValue(true)

    render(
      <HelpMenu activeView="tabs" selectView={vi.fn()} isPluginShell={false} showMedia={true} />,
    )

    const trigger = screen.getByRole('button', { name: 'Help & interactive tours' })
    fireEvent.click(trigger)

    const menu = screen.getByRole('menu')
    expect(menu).toBeInTheDocument()

    const primary = screen.getByRole('menuitem', { name: /Tour TABS View/i })
    fireEvent.click(primary)

    expect(startSpy).toHaveBeenCalledWith('tabs')
    expect(screen.queryByRole('menu')).not.toBeInTheDocument()
  })

  it('omits media view tours in plugin shell and supports resetting progress', () => {
    useTourStore.getState().markTourCompleted('rig')

    render(
      <HelpMenu activeView="rig" selectView={vi.fn()} isPluginShell={true} showMedia={false} />,
    )

    fireEvent.click(screen.getByRole('button', { name: 'Help & interactive tours' }))
    expect(screen.queryByRole('menuitem', { name: /THEORY View/i })).not.toBeInTheDocument()
    expect(screen.queryByRole('menuitem', { name: /TABS View/i })).not.toBeInTheDocument()
    expect(screen.queryByRole('menuitem', { name: /PLAYER View/i })).not.toBeInTheDocument()

    fireEvent.click(screen.getByRole('menuitem', { name: /Reset tour progress/i }))
    expect(useTourStore.getState().progress.completedTours.rig).toBeUndefined()
  })

  it('opens Keyboard Shortcuts dialog from the menu', () => {
    render(
      <HelpMenu activeView="rig" selectView={vi.fn()} isPluginShell={false} showMedia={true} />,
    )

    fireEvent.click(screen.getByRole('button', { name: 'Help & interactive tours' }))
    fireEvent.click(screen.getByRole('menuitem', { name: /Keyboard Shortcuts/i }))

    expect(screen.getByRole('dialog', { name: 'KEYBOARD SHORTCUTS' })).toBeInTheDocument()
    expect(screen.getByText(/Switch scene of the current preset/i)).toBeInTheDocument()
    for (const { description } of SHORTCUTS) {
      expect(screen.getByText(description)).toBeInTheDocument()
    }
  })

  it('searches the shortcuts by key and by words, and forgets the search when closed', () => {
    render(
      <HelpMenu activeView="rig" selectView={vi.fn()} isPluginShell={false} showMedia={true} />,
    )
    const open = () => {
      fireEvent.click(screen.getByRole('button', { name: 'Help & interactive tours' }))
      fireEvent.click(screen.getByRole('menuitem', { name: /Keyboard Shortcuts/i }))
    }
    const search = (value: string) => {
      fireEvent.change(screen.getByRole('searchbox', { name: 'Search shortcuts' }), {
        target: { value },
      })
      return screen.queryAllByRole('definition').map((row) => row.textContent)
    }
    open()
    const all = search('').length
    expect(search('c')).toEqual(['Metronome on / off', 'Tap tempo'])
    expect(search('Shift+C')).toContain('Tap tempo')
    expect(search('Shift+C')).not.toContain('Metronome on / off')
    expect(search('theme')).toEqual(['Switch theme: dark / light'])
    expect(search('player speed')).toEqual(['Adjust playback speed (±5%)'])
    expect(search('banjo')).toEqual([])
    expect(screen.getByRole('status')).toHaveTextContent('No shortcuts match "banjo".')

    fireEvent.click(screen.getByRole('button', { name: 'Done' }))
    open()
    expect(search('')).toHaveLength(all)
    expect(screen.getByRole('searchbox')).toHaveValue('')
  })

  it('renders mobile HelpSheet with contextual tour and shortcuts actions', () => {
    const onClose = vi.fn()
    render(
      <HelpSheet
        open={true}
        onClose={onClose}
        activeView="visuals"
        selectView={vi.fn()}
        isPluginShell={false}
        showMedia={true}
      />,
    )

    expect(screen.getByRole('dialog', { name: 'Help & Tours' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /Tour VISUALS View/i })).toBeInTheDocument()
  })
})
