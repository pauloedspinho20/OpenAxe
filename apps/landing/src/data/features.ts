/** Copy for /features itself; each feature's own copy is in src/content/features. */
export const FEATURES_INDEX = {
  title: 'Everything OpenAxe can do',
  description:
    'Amps, cabs, effects and a synth on a modular grid, plus capture training, theory, tabs, a practice player, visuals and hands-free control.',
} as const

/** The link-preview image a page at `pagePath` gets from src/pages/og. */
export function ogImagePath(pagePath: string): string {
  return `/og/${pagePath.replace(/^\/+|\/+$/g, '')}.png`
}
