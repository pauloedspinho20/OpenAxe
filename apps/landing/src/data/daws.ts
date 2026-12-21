/**
 * Which DAWs can load the OpenAxe plugin, and what the docs say about each.
 *
 * Two facts meet here: which plugin formats a host loads on which OS (public,
 * from each host's own documentation), and which formats OpenAxe ships per OS
 * (the plugin bundles in every release: docs/getting-started/plugin.md and
 * `assetDescription` in lib/releases.ts). A row's formats are where they
 * overlap; daws.test.ts checks that.
 *
 * Statuses come only from the repo's docs. Nothing here is "Tested" until a
 * doc says a host was tested; a host with a documented problem is "Known
 * issue" with a link; the rest "Should work".
 */
import type { BrandId } from './brands'
import type { Os } from '../lib/releases'

export type PluginFormat = 'vst3' | 'clap' | 'au'

export const FORMAT_LABEL: Readonly<Record<PluginFormat, string>> = {
  vst3: 'VST3',
  clap: 'CLAP',
  au: 'AU',
}

/** What each release's plugin bundle holds. No Linux bundle yet (release.yml). */
export const OPENAXE_PLUGIN_FORMATS: Readonly<Record<Os, readonly PluginFormat[]>> = {
  mac: ['vst3', 'clap', 'au'],
  win: ['vst3', 'clap'],
  linux: [],
}

export type DawStatus = 'tested' | 'known-issue' | 'should-work'

export const DAW_STATUS_LABEL: Readonly<Record<DawStatus, string>> = {
  tested: 'Tested',
  'known-issue': 'Known issue',
  'should-work': 'Should work',
}

export interface Daw {
  readonly id: string
  readonly name: string
  /** Only where simple-icons has the host's own mark. */
  readonly brand?: BrandId
  /** Formats the host loads (AU is macOS-only everywhere). */
  readonly hostFormats: readonly PluginFormat[]
  /** Systems the host runs on. */
  readonly hostOs: readonly Os[]
  /** What to load in it, per system: host formats ∩ what OpenAxe ships there. */
  readonly formats: Readonly<Partial<Record<Os, readonly PluginFormat[]>>>
  readonly status: DawStatus
  /** One short line: the problem, or the setup step worth knowing. */
  readonly note?: string
  /** The doc a "Known issue" or "Tested" status comes from. */
  readonly source?: { readonly label: string; readonly href: string }
}

const KNOWN_ISSUE = {
  label: 'Known issue',
  href: '/docs/dev/known-issues#daws-classify-openaxe-as-an-audio-effect-fxamp-not-a-synth-instrument',
}

export const DAWS: readonly Daw[] = [
  {
    id: 'reaper',
    name: 'REAPER',
    hostFormats: ['vst3', 'clap', 'au'],
    hostOs: ['mac', 'win', 'linux'],
    formats: { mac: ['vst3', 'clap', 'au'], win: ['vst3', 'clap'], linux: [] },
    status: 'should-work',
    note: 'To play the synth, arm a MIDI input on the track or route a MIDI track to it.',
  },
  {
    id: 'ableton-live',
    name: 'Ableton Live',
    hostFormats: ['vst3', 'au'],
    hostOs: ['mac', 'win'],
    formats: { mac: ['vst3', 'au'], win: ['vst3'] },
    status: 'known-issue',
    note: 'Loads as an audio effect, not an instrument. Send MIDI from a MIDI track with MIDI To.',
    source: KNOWN_ISSUE,
  },
  {
    id: 'logic-pro',
    name: 'Logic Pro',
    hostFormats: ['au'],
    hostOs: ['mac'],
    formats: { mac: ['au'] },
    status: 'known-issue',
    note: 'Load it under AU MIDI-controlled Effects on a Software Instrument track, and pick your guitar track as its Side Chain.',
    source: KNOWN_ISSUE,
  },
  {
    id: 'bitwig-studio',
    name: 'Bitwig Studio',
    brand: 'bitwig',
    hostFormats: ['vst3', 'clap'],
    hostOs: ['mac', 'win', 'linux'],
    formats: { mac: ['vst3', 'clap'], win: ['vst3', 'clap'], linux: [] },
    status: 'should-work',
  },
  {
    id: 'cubase',
    name: 'Cubase',
    hostFormats: ['vst3'],
    hostOs: ['mac', 'win'],
    formats: { mac: ['vst3'], win: ['vst3'] },
    status: 'should-work',
  },
  {
    id: 'fl-studio',
    name: 'FL Studio',
    hostFormats: ['vst3', 'clap', 'au'],
    hostOs: ['mac', 'win'],
    formats: { mac: ['vst3', 'clap', 'au'], win: ['vst3', 'clap'] },
    status: 'should-work',
  },
  {
    id: 'studio-one',
    name: 'Studio One',
    hostFormats: ['vst3', 'au'],
    hostOs: ['mac', 'win'],
    formats: { mac: ['vst3', 'au'], win: ['vst3'] },
    status: 'should-work',
  },
]

/** The Availability light a status shows: Tested lit green, Known issue amber, Should work unlit. */
export const DAW_STATUS_LED = {
  tested: 'live',
  'known-issue': 'beta',
  'should-work': 'planned',
} as const satisfies Record<DawStatus, 'live' | 'beta' | 'planned'>
