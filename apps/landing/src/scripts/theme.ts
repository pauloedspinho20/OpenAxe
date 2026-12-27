/**
 * The header's theme toggle. The inline script in Base.astro applies the saved
 * theme before first paint; this only handles the button.
 */
const STORAGE_KEY = 'openaxe-theme'
type Theme = 'dark' | 'light'

const META_COLOR: Record<Theme, string> = { dark: '#101010', light: '#e7e2d6' }

function current(): Theme {
  return document.documentElement.dataset.theme === 'light' ? 'light' : 'dark'
}

function sync(theme: Theme): void {
  const label = theme === 'light' ? 'Switch to dark theme' : 'Switch to light theme'
  for (const button of document.querySelectorAll<HTMLButtonElement>('[data-theme-toggle] button')) {
    button.setAttribute('aria-label', label)
    button.title = label
    const glyph = button.querySelector('[data-theme-glyph]')
    if (glyph) glyph.textContent = theme === 'light' ? '☀' : '☾'
  }
}

function apply(theme: Theme): void {
  document.documentElement.dataset.theme = theme
  document.querySelector('meta[name="color-scheme"]')?.setAttribute('content', theme)
  document.querySelector('meta[name="theme-color"]')?.setAttribute('content', META_COLOR[theme])
  try {
    localStorage.setItem(STORAGE_KEY, theme)
  } catch {
    // Private mode or storage disabled: the choice lasts for this page only.
  }
  sync(theme)
}

sync(current())
for (const button of document.querySelectorAll<HTMLButtonElement>('[data-theme-toggle] button')) {
  button.addEventListener('click', () => apply(current() === 'light' ? 'dark' : 'light'))
}
