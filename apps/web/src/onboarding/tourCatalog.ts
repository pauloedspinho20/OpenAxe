import type { AppViewId } from '../appViews'
import type { TourDefinition, TourId, TourRuntimeContext } from './types'

/** What the help menu lists. The steps are in tourSteps.ts, which loads with the first tour. */
export const TOUR_CATALOG: readonly TourDefinition[] = [
  {
    id: 'welcome',
    title: 'Full Walkthrough',
    description: 'Guided overview of the signal grid, scenes, views, and header tools',
    category: 'topic',
  },
  {
    id: 'rig',
    title: 'RIG View',
    description: 'Scenes, input/tuner, grid blocks, inspector, and output rail',
    category: 'view',
    viewId: 'rig',
  },
  {
    id: 'theory',
    title: 'THEORY View',
    description: 'Scales, chords, progressions, ear training, and study exercises',
    category: 'view',
    viewId: 'theory',
    available: (ctx) => ctx.showMedia,
  },
  {
    id: 'tabs',
    title: 'TABS View',
    description: 'Guitar Pro tabs, synced notation, Wait Mode, and ToneLink',
    category: 'view',
    viewId: 'tabs',
    available: (ctx) => ctx.showMedia,
  },
  {
    id: 'player',
    title: 'PLAYER View',
    description: 'Backing tracks, waveform markers, A-B loops, and ToneLink',
    category: 'view',
    viewId: 'player',
    available: (ctx) => ctx.showMedia,
  },
  {
    id: 'visuals',
    title: 'VISUALS View',
    description: '3D audio-reactive scenes, modulation routes, and video recording',
    category: 'view',
    viewId: 'visuals',
  },
  {
    id: 'capture',
    title: 'CAPTURE View',
    description: 'WAV pair or hardware re-amp, alignment, local .nam training, and A/B audition',
    category: 'view',
    viewId: 'capture',
  },
  {
    id: 'grid-routing',
    title: 'Signal Grid & Routing',
    description: 'Placing blocks, semi-auto splicing, parallel routing, and meters',
    category: 'topic',
  },
  {
    id: 'audio-io',
    title: 'Audio I/O & Tuner',
    description:
      'Input/output devices, up to 4 inputs and outputs, DI guitar audition, spectrum, and silent tuner',
    category: 'topic',
  },
  {
    id: 'global-mixer',
    title: 'Global Mixer',
    description: 'Rig, metronome, PLAYER, and TABS levels, separate outputs, and master mute',
    category: 'dialog',
    available: (ctx) => !ctx.isPluginShell,
  },
  {
    id: 'block-details',
    title: 'Block Details, Presets & FX Loops',
    description: 'Per-block presets, monitor tap, EQ/NAM details, and Send/Return hardware loops',
    category: 'topic',
  },
  {
    id: 'synth',
    title: 'Synth Console',
    description: 'Guitar pitch tracking, 3 VCOs, 24 dB Ladder Filter, envelopes, and modulation',
    category: 'topic',
  },
  {
    id: 'fm-synth',
    title: 'FM Synth Console',
    description: 'Play and Edit tabs, operators and algorithms, guitar input, and DX7 import',
    category: 'topic',
  },
  {
    id: 'looper',
    title: 'Looper',
    description: 'Record, overdub, tempo sync, saved loops, and footswitch control',
    category: 'topic',
  },
  {
    id: 'camera-control',
    title: 'Camera & Motion Control',
    description: 'On-device head, mouth & hand tracking for knobs, VISUALS, and THEORY',
    category: 'topic',
    available: (ctx) => !ctx.isPluginShell,
  },
  {
    id: 'scenes-presets',
    title: 'Presets & Scenes',
    description:
      '8 scenes per preset, channels A to D, live switching, the preset list, and JSON export',
    category: 'dialog',
  },
  {
    id: 'tone3000',
    title: 'Tone3000 Catalog',
    description: 'Searching, filtering, inspecting, and loading NAM models & IRs',
    category: 'dialog',
  },
  {
    id: 'midi',
    title: 'MIDI Control',
    description: 'Footswitch scenes, preset changes, and MIDI Learn knob bindings',
    category: 'dialog',
  },
  {
    id: 'settings',
    title: 'Settings & Audio I/O',
    description: 'Audio devices and latency, NAM quality, Tone3000, cache, and full-app backup',
    category: 'dialog',
  },
]

export function getTourDefinition(id: TourId): TourDefinition | undefined {
  return TOUR_CATALOG.find((t) => t.id === id)
}

export function getAvailableTours(ctx: TourRuntimeContext): TourDefinition[] {
  return TOUR_CATALOG.filter((t) => !t.available || t.available(ctx))
}

export function getContextualTourForView(viewId: AppViewId): TourId {
  return viewId
}
