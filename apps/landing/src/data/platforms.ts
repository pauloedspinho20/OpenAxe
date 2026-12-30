/**
 * Where OpenAxe runs and what each target can do. The home page's platform
 * matrix and the hero's availability lights read this. Keep it in step with
 * ARCHITECTURE.md's per-target status table.
 */
import type { Availability } from '@openaxe/ui'
import type { BrandId } from './brands'
import { WEB_APP_URL } from './site'

export type PlatformId = 'web' | 'desktop' | 'plugin' | 'android' | 'ios'

/** The platforms the capability matrix compares; the mobile apps are too early for it. */
export type ComparedPlatformId = Exclude<PlatformId, 'android' | 'ios'>

export interface Platform {
  readonly id: PlatformId
  readonly name: string
  readonly status: Availability
  /** Where it runs, short. */
  readonly runsOn: string
  /** The marks of what it runs on or in, with the name shown beside each. */
  readonly brands: readonly { readonly id: BrandId; readonly label: string }[]
  /** How to get it. */
  readonly cta: { readonly label: string; readonly href: string } | null
}

export const PLATFORMS: readonly Platform[] = [
  {
    id: 'web',
    name: 'Web app',
    status: 'live',
    runsOn: 'Any modern browser',
    brands: [
      { id: 'chrome', label: 'Chrome' },
      { id: 'firefox', label: 'Firefox' },
      { id: 'safari', label: 'Safari' },
    ],
    cta: { label: 'Open the app', href: WEB_APP_URL },
  },
  {
    id: 'desktop',
    name: 'Desktop',
    status: 'live',
    runsOn: 'macOS · Windows · Linux',
    brands: [
      { id: 'apple', label: 'macOS' },
      { id: 'windows', label: 'Windows' },
      { id: 'linux', label: 'Linux' },
    ],
    cta: { label: 'Download', href: '/download' },
  },
  {
    id: 'plugin',
    name: 'Plugin',
    status: 'beta',
    runsOn: 'VST3 · CLAP · AU',
    brands: [
      { id: 'vst3', label: 'VST3' },
      { id: 'clap', label: 'CLAP' },
      { id: 'au', label: 'AU' },
    ],
    cta: { label: 'Download', href: '/download' },
  },
  {
    id: 'android',
    name: 'Android',
    status: 'beta',
    runsOn: 'Android 10 and newer',
    brands: [{ id: 'android', label: 'Android' }],
    cta: { label: 'Download', href: '/download?os=android' },
  },
  {
    id: 'ios',
    name: 'iOS',
    status: 'planned',
    runsOn: 'iPhone · iPad',
    brands: [{ id: 'ios', label: 'iOS' }],
    cta: null,
  },
]

/** One row of the matrix: a capability and its support per platform. */
export interface Capability {
  readonly label: string
  /** `true`, `false`, or a short qualifier shown instead of a tick. */
  readonly support: Readonly<Record<ComparedPlatformId, boolean | string>>
}

export const CAPABILITIES: readonly Capability[] = [
  { label: 'Amps, cabs, effects, synth', support: { web: true, desktop: true, plugin: true } },
  { label: 'Tone3000 library', support: { web: true, desktop: true, plugin: true } },
  {
    label: 'MIDI control',
    support: { web: 'Chrome · Firefox', desktop: true, plugin: 'Host MIDI' },
  },
  {
    label: 'Multi-channel interfaces',
    support: { web: true, desktop: true, plugin: 'Host buses' },
  },
  { label: 'Theory and tabs', support: { web: true, desktop: true, plugin: false } },
  { label: 'Audio-reactive visuals', support: { web: true, desktop: true, plugin: true } },
  { label: 'Practice player', support: { web: true, desktop: true, plugin: false } },
  {
    label: 'Capture training',
    support: { web: 'WebGPU / CPU', desktop: '+ local NAM trainer', plugin: 'WAV pair import' },
  },
  { label: 'Host automation', support: { web: false, desktop: false, plugin: true } },
]

/** Audio path per platform, for the matrix's latency row. */
export const LATENCY: Readonly<Record<ComparedPlatformId, string>> = {
  web: 'Browser audio (128-sample blocks)',
  desktop: 'Native audio I/O, 128 frames by default',
  plugin: "Your DAW's buffer",
}
