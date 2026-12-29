/**
 * What the promo video shows (scripts/make-promo.mjs). Edit this file and run
 * `pnpm promo`: nothing else decides the text, order or timing.
 *
 * Shots play in order. Each one records the running app, so a new look only
 * needs a new run.
 *   id       also the action that drives the app: ACTIONS in make-promo.mjs
 *   seconds  how long it is on screen
 *   title    the big line; `text` is the small one under it
 *   full     fills the frame with the app's visual, instead of the app in a panel
 *   scene    the VISUALS scene to show (full shots)
 *   card     'end' draws the logo and link over the shot
 */
export const SHOTS = [
  {
    id: 'visual',
    full: true,
    scene: 'Event Horizon',
    seconds: 3,
    title: 'Your whole guitar rig',
    text: 'Free and open source',
  },
  {
    id: 'rig',
    seconds: 5,
    title: 'Build your rig',
    text: 'Neural amps, cabs and 15 effects',
  },
  {
    id: 'scenes',
    seconds: 4,
    title: 'Change your whole sound',
    text: '8 scenes in every preset',
  },
  {
    id: 'tabs',
    seconds: 4,
    title: 'Learn the song',
    text: 'Tabs, theory and backing tracks',
  },
  {
    id: 'visual',
    full: true,
    scene: 'Distilled Cube',
    seconds: 2.5,
    title: 'See what you play',
    text: '25 visuals that react to you',
  },
  {
    id: 'visual',
    full: true,
    scene: 'Plasma Globe',
    seconds: 2.5,
    title: 'See what you play',
    text: '25 visuals that react to you',
  },
  {
    id: 'capture',
    seconds: 3,
    title: 'Capture your own amp',
    text: 'Train the model on your computer',
  },
  {
    id: 'visual',
    full: true,
    scene: 'Cymatics',
    seconds: 5,
    card: 'end',
    title: 'Play now in your browser',
    text: 'openaxe.pages.dev',
    note: 'Also on desktop and in your DAW',
  },
]

/** The guitar everyone hears and the visuals react to: a label in the app's DI Sample list. */
export const DEMO_SOUND = 'Fender Stratocaster - Bridge Pickup Rhythm'

/**
 * Output sizes. `app` is where the app panel goes, `zoom` how much larger than
 * on a normal screen it is drawn, and `title` the height of the big line.
 */
export const FORMATS = {
  landscape: {
    width: 1920,
    height: 1080,
    app: { x: 192, y: 226, width: 1536, height: 854 },
    zoom: 1.2,
    title: 76,
    textTop: 54,
  },
  vertical: {
    width: 1080,
    height: 1920,
    app: { x: 90, y: 520, width: 900, height: 1080 },
    zoom: 2.25,
    title: 72,
    textTop: 250,
  },
  square: {
    width: 1080,
    height: 1080,
    app: { x: 60, y: 230, width: 960, height: 850 },
    zoom: 1.2,
    title: 58,
    textTop: 60,
  },
}
