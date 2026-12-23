import type { ImageMetadata } from 'astro'
import capture from '../assets/screenshots/feature-capture.webp'
import player from '../assets/screenshots/feature-player.webp'
import tabs from '../assets/screenshots/feature-tabs.webp'
import theory from '../assets/screenshots/feature-theory.webp'
import visuals from '../assets/screenshots/feature-visuals-cube.webp'
import rig from '../assets/screenshots/hero-rig.webp'

/** The app's top-level views (apps/web/src/appViews.ts), as the site presents them. */
export interface Room {
  /** The app's view id. */
  readonly id: 'rig' | 'theory' | 'tabs' | 'player' | 'visuals' | 'capture'
  /** The view's name in the app's header. */
  readonly name: string
  readonly title: string
  readonly summary: string
  readonly image: ImageMetadata
  /** Optional demo video under /media/ shown instead of the static screenshot. */
  readonly video?: string
  readonly alt: string
}

export const ROOMS: readonly Room[] = [
  {
    id: 'rig',
    name: 'Rig',
    title: 'Amps, cabs and effects on a grid',
    summary:
      'Load NAM captures and cab IRs, add effects, a guitar synth and a looper, and route them in parallel. Save presets with eight scenes, map MIDI, tune up.',
    image: rig,
    alt: 'The RIG view: amp, cab and effect blocks on the grid with the master section',
  },
  {
    id: 'theory',
    name: 'Theory',
    title: 'Scales, chords and ear training',
    summary:
      'See scales and arpeggios on the fretboard, build progressions, and train your ear, then send any of it to Tabs to play along.',
    image: theory,
    alt: 'The THEORY view with a scale on the fretboard',
  },
  {
    id: 'tabs',
    name: 'Tabs',
    title: 'Read, edit and play tabs',
    summary:
      'Open Guitar Pro, MusicXML, MIDI and AlphaTex files, edit them, and hear them through your own rig.',
    image: tabs,
    alt: 'The TABS view showing a score with tablature',
  },
  {
    id: 'player',
    name: 'Player',
    title: 'Practice with backing tracks',
    summary: 'Slow a track down or change its key, loop a section A to B, and run a set list.',
    image: player,
    alt: 'The PLAYER view with a backing track waveform and an A-B loop',
  },
  {
    id: 'visuals',
    name: 'Visuals',
    title: 'Visuals that react to your playing',
    summary: 'WebGPU scenes driven by your guitar, with camera control and recording built in.',
    image: visuals,
    alt: 'The VISUALS view rendering an audio-reactive cube scene',
  },
  {
    id: 'capture',
    name: 'Capture',
    title: 'Train your own captures',
    summary:
      'Re-amp your gear or drop a WAV pair, train a .nam model on your GPU in the browser, and put it straight on the rig.',
    image: capture,
    alt: 'The CAPTURE view after aligning a recording, with diagnostics',
  },
]
