import { initTheme } from './theme'
import { initNav } from './nav'
import { initTabs } from './tabs'
import { getLatestVersionString, initDownloads } from './releases'
import { initVendors } from './vendors'

const WEB_APP_URL = 'https://openaxe.pages.dev'

declare const __OPENAXE_VERSION__: string

initTheme()
initNav()
initTabs()
initDownloads()
initVendors()

// The hero knob and the signal-chain rack are React islands in index.astro
// (`client:only`), so Astro loads them and React's dev preamble itself.

const versionEl = document.getElementById('landing-version')
if (versionEl) {
  const version = getLatestVersionString() ?? __OPENAXE_VERSION__
  versionEl.textContent = `v${version}`
  versionEl.setAttribute('aria-label', `version v${version}`)
}

const yearEl = document.getElementById('footer-year')
if (yearEl) {
  yearEl.textContent = String(new Date().getFullYear())
}

for (const el of document.querySelectorAll<HTMLAnchorElement>('a[data-web-app]')) {
  el.href = WEB_APP_URL
}
