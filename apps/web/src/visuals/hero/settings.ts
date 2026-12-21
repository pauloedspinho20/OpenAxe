/**
 * The hero's tuned values: overrides on top of the VISUALS Cymatics scene's
 * own defaults, plus a few settings that only the landing has. The tuning
 * panel (`?tune`) edits a live copy and exports it as JSON; paste that JSON
 * over HERO_SETTINGS to make it the shipped look.
 */
import { cymatics } from '../scenes/cymatics/definition'
import { defaultParams, type ParamValue, type ParamValues } from '../types'

export interface LandingSettings {
  /** Frequency at the knob's minimum, Hz. */
  minHz: number
  /** Frequency at the knob's maximum, Hz. */
  maxHz: number
  /** Where the knob starts, 0..1. */
  knobStart: number
  /** Opacity of the particle canvas, 0..1. */
  opacity: number
  /** Strength of the fade behind the headline, 0..1. */
  scrim: number
  /** Particle count multiplier on narrow screens (below 900 px). */
  mobileParticles: number
  /** Seconds between random turns until the user grabs the knob; 0 = off. */
  autoRotateEvery: number
  /** How long each random turn takes, seconds. */
  autoRotateGlide: number
}

export interface HeroSettings {
  /** Only the Cymatics params that differ from the scene's defaults. */
  scene: ParamValues
  landing: LandingSettings
}

export const HERO_SETTINGS: HeroSettings = {
  scene: {
    pitchScale: 1.38,
    harmonics: 0.82,
    quantize: false,
    morphTime: 0.35,
    m1: 8,
    amp2: 0.71,
    n3: 8,
    amp3: 1,
    vibration: 4,
    speed: 4,
    damping: 0.908,
    noise: 0.77,
    shake: 0.24,
    particleCount: 200000,
    particleSize: 0.9,
    brightness: 0.85,
    glow: 0,
  },
  landing: {
    minHz: 40,
    maxHz: 5220,
    knobStart: 0.5,
    opacity: 0.4,
    scrim: 0,
    mobileParticles: 1,
    autoRotateEvery: 3.5,
    autoRotateGlide: 0.8,
  },
}

/** Params the hero sets itself, so the panel doesn't offer them. */
export const HIDDEN_SCENE_PARAMS = new Set(['backgroundColor', 'zoom', 'resetView', 'paused'])

export const LANDING_PARAMS: readonly {
  key: keyof LandingSettings
  label: string
  min: number
  max: number
  step: number
}[] = [
  { key: 'minHz', label: 'Knob min (Hz)', min: 20, max: 1000, step: 1 },
  { key: 'maxHz', label: 'Knob max (Hz)', min: 200, max: 8000, step: 10 },
  { key: 'knobStart', label: 'Knob start', min: 0, max: 1, step: 0.01 },
  { key: 'opacity', label: 'Canvas opacity', min: 0, max: 1, step: 0.01 },
  { key: 'scrim', label: 'Headline fade', min: 0, max: 1, step: 0.01 },
  { key: 'mobileParticles', label: 'Mobile particles ×', min: 0.1, max: 1, step: 0.05 },
  { key: 'autoRotateEvery', label: 'Auto-turn every (s)', min: 0, max: 15, step: 0.5 },
  { key: 'autoRotateGlide', label: 'Auto-turn glide (s)', min: 0, max: 3, step: 0.05 },
]

export const SCENE_DEFAULTS: Readonly<ParamValues> = defaultParams(cymatics)

/** Knob position (0..1) -> frequency, exponential between minHz and maxHz. */
export function knobToHz(value: number, s: LandingSettings): number {
  const lo = Math.max(1, Math.min(s.minHz, s.maxHz))
  const hi = Math.max(lo, s.maxHz)
  return lo * Math.pow(hi / lo, Math.min(1, Math.max(0, value)))
}

// ---- Live store (shared by the background, the knob and the panel) --------

type Listener = () => void

export interface HeroState {
  /** Full scene params: defaults with the overrides applied. */
  scene: ParamValues
  landing: LandingSettings
  /** Knob position, 0..1. */
  knob: number
}

function initialState(): HeroState {
  return {
    scene: { ...SCENE_DEFAULTS, ...HERO_SETTINGS.scene },
    landing: { ...HERO_SETTINGS.landing },
    knob: HERO_SETTINGS.landing.knobStart,
  }
}

let state = initialState()
const listeners = new Set<Listener>()
const emit = () => {
  for (const l of listeners) l()
}

export const heroStore = {
  get: (): HeroState => state,
  subscribe(listener: Listener): () => void {
    listeners.add(listener)
    return () => listeners.delete(listener)
  },
  setKnob(knob: number) {
    state = { ...state, knob }
    emit()
  },
  setScene(key: string, value: ParamValue) {
    state = { ...state, scene: { ...state.scene, [key]: value } }
    emit()
  },
  setLanding<K extends keyof LandingSettings>(key: K, value: LandingSettings[K]) {
    state = { ...state, landing: { ...state.landing, [key]: value } }
    emit()
  },
  reset() {
    state = initialState()
    emit()
  },
}

/** The current values in HERO_SETTINGS' shape, scene params trimmed to the non-defaults. */
export function exportSettings(s: HeroState = state): HeroSettings {
  const scene: ParamValues = {}
  for (const [key, value] of Object.entries(s.scene)) {
    if (HIDDEN_SCENE_PARAMS.has(key)) continue
    if (SCENE_DEFAULTS[key] !== value) scene[key] = value
  }
  return { scene, landing: { ...s.landing } }
}
