import { useCallback, useEffect } from 'react'
import { create } from 'zustand'

export type Theme = 'dark' | 'light'

/** Labels for the two finishes, as Settings → General shows them. */
export const THEME_LABELS: Record<Theme, string> = {
  dark: 'Carbon (dark)',
  light: 'Aluminum (light)',
}

const STORAGE_KEY = 'openaxe:theme'

const THEME_COLORS: Record<Theme, string> = {
  dark: '#101010',
  light: '#e7e2d6',
}

function readStoredTheme(): Theme {
  if (typeof localStorage === 'undefined') return 'dark'
  const stored = localStorage.getItem(STORAGE_KEY)
  return stored === 'light' ? 'light' : 'dark'
}

/**
 * One copy of the theme for the whole app, so the header switch, the mobile
 * tools sheet and Settings → General never disagree. Persisted by hand under
 * its long-standing key (backups and Delete All Data use the same key).
 */
const useThemeStore = create<{ theme: Theme }>()(() => ({ theme: readStoredTheme() }))

/** Test hook: re-read the stored theme, as a fresh page load would. */
export function reloadThemeForTest(): void {
  useThemeStore.setState({ theme: readStoredTheme() })
}

/** Switch to the other finish. Works outside React: the mounted useTheme applies it. */
export function toggleTheme(): void {
  useThemeStore.setState((s) => ({ theme: s.theme === 'dark' ? 'light' : 'dark' }))
}

/**
 * Two hardware finishes ("Carbon"/dark, "Aluminum"/light), not a website's
 * light/dark mode - persisted explicitly rather than following
 * prefers-color-scheme, since a physical device doesn't relight itself for
 * the OS's setting. Applies via a `data-theme` attribute on <html> (see
 * index.css) so plain CSS handles the actual re-theming.
 */
export function useTheme() {
  const theme = useThemeStore((s) => s.theme)

  useEffect(() => {
    document.documentElement.dataset.theme = theme
    localStorage.setItem(STORAGE_KEY, theme)

    let meta = document.querySelector<HTMLMetaElement>('meta[name="theme-color"]')
    if (!meta && document.head) {
      meta = document.createElement('meta')
      meta.name = 'theme-color'
      document.head.appendChild(meta)
    }
    if (meta) meta.content = THEME_COLORS[theme]
  }, [theme])

  const setTheme = useCallback((next: Theme) => useThemeStore.setState({ theme: next }), [])

  return { theme, setTheme, toggleTheme }
}
