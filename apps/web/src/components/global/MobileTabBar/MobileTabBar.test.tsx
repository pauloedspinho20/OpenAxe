// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen } from '@testing-library/react'
import { MobileTabBar, type MobileTabBarItem } from './MobileTabBar'

const ITEMS: MobileTabBarItem[] = [
  { value: 'rig', label: 'RIG', icon: <span>R</span>, title: 'Signal rig and scenes' },
  { value: 'tabs', label: 'TABS', icon: <span>T</span>, title: 'Tabs' },
  { value: 'visuals', label: 'VISUALS', icon: <span>V</span>, title: 'Audio-reactive visuals' },
]

describe('MobileTabBar', () => {
  it('renders a Views navigation landmark with active aria-current="page"', () => {
    render(<MobileTabBar items={ITEMS} value="rig" onChange={vi.fn()} />)

    const nav = screen.getByRole('navigation', { name: 'Views' })
    expect(nav).toHaveAttribute('data-testid', 'mobile-tab-bar')

    const rigBtn = screen.getByRole('button', { name: 'RIG' })
    const tabsBtn = screen.getByRole('button', { name: 'TABS' })
    const visualsBtn = screen.getByRole('button', { name: 'VISUALS' })

    expect(rigBtn).toHaveAttribute('aria-current', 'page')
    expect(tabsBtn).not.toHaveAttribute('aria-current')
    expect(visualsBtn).not.toHaveAttribute('aria-current')
  })

  it('calls onChange with the selected view id when clicked', () => {
    const onChange = vi.fn()
    render(<MobileTabBar items={ITEMS} value="rig" onChange={onChange} />)

    fireEvent.click(screen.getByRole('button', { name: 'TABS' }))
    expect(onChange).toHaveBeenCalledWith('tabs')

    fireEvent.click(screen.getByRole('button', { name: 'VISUALS' }))
    expect(onChange).toHaveBeenCalledWith('visuals')
  })

  it('marks a tab button as status-active when statusActive is true', () => {
    const items: MobileTabBarItem[] = [
      { value: 'rig', label: 'RIG', icon: <span>R</span>, statusActive: true },
      { value: 'tabs', label: 'TABS', icon: <span>T</span>, statusActive: true },
      { value: 'player', label: 'PLAYER', icon: <span>P</span>, statusActive: false },
    ]
    render(<MobileTabBar items={items} value="rig" onChange={vi.fn()} />)

    expect(screen.getByRole('button', { name: 'RIG' })).toHaveAttribute(
      'data-status-active',
      'true',
    )
    expect(screen.getByRole('button', { name: 'TABS' })).toHaveAttribute(
      'data-status-active',
      'true',
    )
    expect(screen.getByRole('button', { name: 'PLAYER' })).not.toHaveAttribute('data-status-active')
  })
})
