import pkg from '../../package.json'

/** The web app. `main.ts` also rewrites every `a[data-web-app]` to this at runtime. */
export const WEB_APP_URL = 'https://openaxe.pages.dev'
export const GITHUB_URL = 'https://github.com/pauloedspinho20/OpenAxe'
export const VERSION: string = pkg.version

export const SITE_NAME = 'OpenAxe'
export const DEFAULT_OG_IMAGE = '/og-image.png'
export const DEFAULT_OG_IMAGE_ALT =
  'The OpenAxe modular guitar rig with amps, cabs and effects on a 4×10 grid'

export interface NavItem {
  readonly label: string
  readonly href: string
  /** Path that marks this item as the current page (`aria-current="page"`). */
  readonly match?: string
}

export const PRIMARY_NAV: readonly NavItem[] = [
  { label: 'Features', href: '/#rooms' },
  { label: 'Rig', href: '/#signal-chain' },
  { label: 'Platforms', href: '/#platforms' },
  { label: 'Download', href: '/download', match: '/download' },
]

export interface FooterLink {
  readonly label: string
  readonly href: string
  readonly external?: boolean
  readonly icon?: 'github' | 'nam'
}

export const FOOTER_LINKS: readonly FooterLink[] = [
  { label: 'Home', href: '/' },
  { label: 'Web Studio', href: WEB_APP_URL, external: true },
  { label: 'Download', href: '/download' },
  { label: 'Licenses', href: '/docs/dev/licenses' },
  { label: 'GitHub', href: GITHUB_URL, external: true, icon: 'github' },
  { label: 'GPLv3 License', href: `${GITHUB_URL}/blob/main/LICENSE`, external: true },
  {
    label: 'NAMCore',
    href: 'https://github.com/sdatkinson/NeuralAmpModelerCore',
    external: true,
    icon: 'nam',
  },
  { label: 'Tone3000', href: 'https://www.tone3000.com', external: true },
]

/**
 * The public path of a page: pages build to `download.html` but are served at
 * `/download` (and the home page at `/`), so canonical URLs and nav matching
 * must drop the file extension.
 */
export function cleanPath(pathname: string): string {
  const path = pathname.replace(/(^|\/)index\.html$/, '$1').replace(/\.html$/, '')
  return path === '' ? '/' : path
}
