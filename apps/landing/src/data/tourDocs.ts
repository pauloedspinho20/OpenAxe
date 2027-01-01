/**
 * Every help tour in the app (generated/tours.json, from tourCatalog.ts) and
 * the one docs page that covers it. Phase 9 of #671 adds a "Read the full
 * guide" link to each tour from this map. tourDocs.test.ts fails when a tour
 * has no entry here or an entry points at a page that doesn't exist.
 */
export const TOUR_DOCS: Readonly<Record<string, string>> = {
  welcome: '/docs/getting-started/first-sound',
  rig: '/docs/rig',
  'grid-routing': '/docs/rig/grid-and-cabling',
  'block-details': '/docs/rig/block-details',
  'audio-io': '/docs/audio-setup',
  'global-mixer': '/docs/rig/global-mixer',
  tone3000: '/docs/amps-and-cabs/tone3000',
  'scenes-presets': '/docs/presets-and-scenes',
  synth: '/docs/synth',
  'fm-synth': '/docs/fm-synth',
  looper: '/docs/looper',
  midi: '/docs/control/midi',
  'camera-control': '/docs/control/camera',
  theory: '/docs/practice/theory',
  tabs: '/docs/practice/tabs',
  player: '/docs/practice/player',
  visuals: '/docs/visuals',
  capture: '/docs/capture',
  settings: '/docs/settings',
}
