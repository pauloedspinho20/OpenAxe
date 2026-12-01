// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen } from '@testing-library/react'
import { MobileTabBar, type MobileTabBarItem } from './MobileTabBar'

const ITEMS: MobileTabBarItem[] = [
  { value: 'rig', label: 'RIG', icon: <span>R</span>, title: 'Signal rig and scenes' },
  { value: 'learn', label: 'LEARN', icon: <span>L</span>, title: 'Media Center' },
  { value: 'visuals', label: 'VISUALS', icon: <span>V</span>, title: 'Audio-reactive visuals' },
]

describe('MobileTabBar', () => {
  it('renders a Views navigation landmark with active aria-current="page"', () => {
    render(<MobileTabBar items={ITEMS} value="rig" onChange={vi.fn()} />)

    const nav = screen.getByRole('navigation', { name: 'Views' })
    expect(nav).toHaveAttribute('data-testid', 'mobile-tab-bar')

    const rigBtn = screen.getByRole('button', { name: 'RIG' })
    const learnBtn = screen.getByRole('button', { name: 'LEARN' })
    const visualsBtn = screen.getByRole('button', { name: 'VISUALS' })

    expect(rigBtn).toHaveAttribute('aria-current', 'page')
    expect(learnBtn).not.toHaveAttribute('aria-current')
    expect(visualsBtn).not.toHaveAttribute('aria-current')
  })

  it('calls onChange with the selected view id when clicked', () => {
    const onChange = vi.fn()
    render(<MobileTabBar items={ITEMS} value="rig" onChange={onChange} />)

    fireEvent.click(screen.getByRole('button', { name: 'LEARN' }))
    expect(onChange).toHaveBeenCalledWith('learn')

    fireEvent.click(screen.getByRole('button', { name: 'VISUALS' }))
    expect(onChange).toHaveBeenCalledWith('visuals')
  })
})
