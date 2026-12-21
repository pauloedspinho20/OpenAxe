import pkg from '../../package.json'

/** The web app. */
export const WEB_APP_URL = 'https://openaxe.pages.dev'

/**
 * The web app, opened on one of its views. The app can't open a view from
 * the URL yet (phase 9 of #671 adds `?view=`), so this is the app's root
 * until then; pages already pass the view they mean.
 */
export function appUrl(_view?: string): string {
  return WEB_APP_URL
}
export const GITHUB_URL = 'https://github.com/pauloedspinho20/OpenAxe'
export const ISSUES_URL = `${GITHUB_URL}/issues`
export const LICENSE_URL = `${GITHUB_URL}/blob/main/LICENSE`
export const GITHUB_SPONSORS_URL = 'https://github.com/sponsors/pauloedspinho20'
export const BUY_ME_A_COFFEE_URL = 'https://buymeacoffee.com/hotdogtor'
export const SUPPORT_PATH = '/support'
/** Version of this source tree; the downloadable one is LATEST_VERSION in ./releases. */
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

/** Header navigation. */
export const PRIMARY_NAV: readonly NavItem[] = [
  { label: 'Features', href: '/features', match: '/features' },
  { label: 'Docs', href: '/docs', match: '/docs' },
  { label: 'Blog', href: '/blog', match: '/blog' },
  { label: 'Platforms', href: '/#platforms' },
  { label: 'Download', href: '/download', match: '/download' },
]

export interface FooterLink {
  readonly label: string
  readonly href: string
  readonly external?: boolean
}

export interface FooterColumn {
  readonly title: string
  readonly links: readonly FooterLink[]
}

export const FOOTER_COLUMNS: readonly FooterColumn[] = [
  {
    title: 'Product',
    links: [
      { label: 'Open the app', href: WEB_APP_URL, external: true },
      { label: 'Download', href: '/download' },
      { label: 'Features', href: '/features' },
      { label: 'Platforms', href: '/#platforms' },
      { label: 'Will it run here?', href: '/compatibility' },
      { label: 'Roadmap', href: '/roadmap' },
      { label: 'Changelog', href: '/changelog' },
    ],
  },
  {
    title: 'Guides',
    links: [
      { label: 'Grid & cabling', href: '/docs/rig/grid-and-cabling' },
      { label: 'Presets & scenes', href: '/docs/presets-and-scenes' },
      { label: 'Capture', href: '/docs/capture' },
      { label: 'Blog', href: '/blog' },
      { label: 'RSS feed', href: '/rss.xml' },
    ],
  },
  {
    title: 'Docs',
    links: [
      { label: 'Getting started', href: '/docs/getting-started' },
      { label: 'Audio setup', href: '/docs/audio-setup' },
      { label: 'Your data', href: '/docs/your-data' },
      { label: 'Help', href: '/docs/help' },
      { label: 'Developer guide', href: '/docs/dev' },
    ],
  },
  {
    title: 'Community',
    links: [
      { label: 'Support OpenAxe', href: SUPPORT_PATH },
      { label: 'GitHub Sponsors', href: GITHUB_SPONSORS_URL, external: true },
      { label: 'Buy Me a Coffee', href: BUY_ME_A_COFFEE_URL, external: true },
      { label: 'Community', href: '/community' },
      { label: 'GitHub', href: GITHUB_URL, external: true },
      { label: 'Discussions', href: `${GITHUB_URL}/discussions`, external: true },
      { label: 'Report a bug', href: ISSUES_URL, external: true },
      { label: 'Press kit', href: '/press' },
      { label: 'Tone3000', href: 'https://www.tone3000.com', external: true },
      {
        label: 'Neural Amp Modeler',
        href: 'https://github.com/sdatkinson/NeuralAmpModelerCore',
        external: true,
      },
    ],
  },
  {
    title: 'Legal',
    links: [
      { label: 'GPLv3 license', href: LICENSE_URL, external: true },
      { label: 'Third-party licenses', href: '/docs/dev/licenses' },
      { label: 'Accessibility', href: '/accessibility' },
    ],
  },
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
