export type HardwareFinish = 'dark' | 'light'

const STORAGE_KEY = 'openaxe-theme'

const THEME_META_COLOR: Record<HardwareFinish, string> = {
  dark: '#101010',
  light: '#e7e2d6',
}

function readStoredFinish(): HardwareFinish {
  try {
    return localStorage.getItem(STORAGE_KEY) === 'light' ? 'light' : 'dark'
  } catch {
    return 'dark'
  }
}

function writeStoredFinish(finish: HardwareFinish): void {
  try {
    localStorage.setItem(STORAGE_KEY, finish)
  } catch {
    // Storage may be blocked in restricted browsing contexts.
  }
}

/** The toggle is a plain button (`[data-theme-toggle]`) or a HardwareButton inside a host. */
const TOGGLE_SELECTOR = '[data-theme-toggle], [data-theme-toggle-host] button'

function syncFinishControls(finish: HardwareFinish): void {
  const isLight = finish === 'light'
  const nextLabel = isLight ? 'Switch to dark theme' : 'Switch to light theme'

  for (const btn of document.querySelectorAll<HTMLButtonElement>(TOGGLE_SELECTOR)) {
    const labelTarget = btn.querySelector<HTMLElement>('[data-theme-label]') ?? btn
    labelTarget.textContent = isLight ? '☀' : '☾'
    // The label names the action, so the button carries no pressed state: a
    // changing label plus aria-pressed would read as "switch to dark, pressed".
    btn.removeAttribute('aria-pressed')
    btn.setAttribute('aria-label', nextLabel)
    btn.title = nextLabel
  }
}

/** Applies the chosen hardware finish to the document, browser chrome meta tags, and controls. */
export function applyFinish(finish: HardwareFinish, persist = true): void {
  document.documentElement.setAttribute('data-theme', finish)

  const colorSchemeMeta = document.querySelector<HTMLMetaElement>('meta[name="color-scheme"]')
  if (colorSchemeMeta) colorSchemeMeta.content = finish

  const themeColorMeta = document.querySelector<HTMLMetaElement>('meta[name="theme-color"]')
  if (themeColorMeta) themeColorMeta.content = THEME_META_COLOR[finish]

  if (persist) writeStoredFinish(finish)
  syncFinishControls(finish)
}

/** Initializes the light/dark theme toggle and cross-tab sync. */
export function initTheme(): void {
  applyFinish(readStoredFinish(), false)

  for (const btn of document.querySelectorAll<HTMLButtonElement>(TOGGLE_SELECTOR)) {
    btn.addEventListener('click', () => {
      const current =
        document.documentElement.getAttribute('data-theme') === 'light' ? 'light' : 'dark'
      applyFinish(current === 'dark' ? 'light' : 'dark')
    })
  }

  window.addEventListener('storage', (event) => {
    if (event.key !== STORAGE_KEY) return
    const next: HardwareFinish = event.newValue === 'light' ? 'light' : 'dark'
    applyFinish(next, false)
  })
}
