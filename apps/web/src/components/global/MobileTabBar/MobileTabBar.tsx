import type { ReactNode } from 'react'
import type { AppViewId } from '../../../appViews'
import styles from './MobileTabBar.module.css'

export interface MobileTabBarItem {
  value: AppViewId
  label: string
  icon: ReactNode
  title?: string
  /** Tint the tab icon and label green when this view has active status (playing, training, etc.). */
  statusActive?: boolean
}

export interface MobileTabBarProps {
  items: MobileTabBarItem[]
  value: AppViewId
  onChange: (value: AppViewId) => void
}

/**
 * Fixed bottom navigation bar shown on mobile viewports for switching
 * between top-level app views (`RIG`, `THEORY`, `TABS`, `PLAYER`, `VISUALS`, `CAPTURE`).
 */
export function MobileTabBar({ items, value, onChange }: MobileTabBarProps) {
  return (
    <nav
      className={styles.bar}
      aria-label="Views"
      data-testid="mobile-tab-bar"
      data-tour="mobile-tabbar"
    >
      {items.map((item) => {
        const isActive = item.value === value
        return (
          <button
            key={item.value}
            type="button"
            className={`${styles.tab} ${isActive ? styles.tabActive : ''} ${item.statusActive ? styles.tabStatusActive : ''}`}
            aria-current={isActive ? 'page' : undefined}
            data-status-active={item.statusActive ? 'true' : undefined}
            title={item.title}
            onClick={() => onChange(item.value)}
          >
            <span className={styles.icon} aria-hidden="true">
              {item.icon}
            </span>
            <span className={styles.label}>{item.label}</span>
          </button>
        )
      })}
    </nav>
  )
}
