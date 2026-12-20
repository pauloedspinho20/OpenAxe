/**
 * Runs the VISUALS Cymatics scene as a backdrop (the landing hero, the app's
 * power gate). A minimal host: VisualsEngine also does audio analysis,
 * modulation, MIDI and recording, none of which a backdrop needs. The logo
 * knob stands in for the pitch detector: the scene's "Follow pitch" pattern
 * reads `audio.hz`, so the knob's frequency picks the plate modes with the
 * scene's own rule and glide.
 *
 * Fills `host` (position it yourself). Pauses while off screen or the tab is
 * hidden, and with reduced motion settles for a few seconds after each
 * change, then stops. On the light finish the additive sand can't show on a
 * light ground, so the scene draws on the chassis' inverse and the canvas is
 * inverted back: dark grains on aluminium, hues kept by the hue-rotate.
 */
import type { WebGPURenderer } from 'three/webgpu'

import { emptyFeatures } from '../audio/features'
import { cymatics } from '../scenes/cymatics/definition'
import type { ParamValues, SceneInstance, SceneModule } from '../types'
import { heroStore, knobToHz, type HeroState } from './settings'

const REBUILD_KEYS = new Set(
  cymatics.params.filter((p) => 'rebuild' in p && p.rebuild).map((p) => p.key),
)
const MAX_DPR = 1.5
/** With reduced motion, how long the sand animates after a change. */
const SETTLE_SECONDS = 4

function cssColor(name: string, fallback: string): string {
  const v = getComputedStyle(document.documentElement).getPropertyValue(name).trim()
  return /^#[0-9a-f]{6}$/i.test(v) ? v : fallback
}

/** '#rrggbb' -> its RGB inverse, for the light finish. */
function invertHex(hex: string): string {
  const v = 0xffffff ^ parseInt(hex.slice(1), 16)
  return `#${v.toString(16).padStart(6, '0')}`
}

export interface BackdropOptions {
  /**
   * Frequency (Hz) for the scene at a time in seconds since the start. Given,
   * it replaces the logo knob, so the backdrop plays by itself (the landing's
   * section bands).
   */
  hz?: (time: number) => number
  /** Scene params over the hero's tuned ones (palette, harmonics, …). */
  scene?: ParamValues
  /** Particle count multiplier over the hero's, 0..1. */
  particles?: number
}

export async function startHeroBackground(
  host: HTMLElement,
  options: BackdropOptions = {},
): Promise<() => void> {
  const canvas = document.createElement('canvas')
  canvas.setAttribute('aria-hidden', 'true')
  canvas.style.cssText = 'display:block;width:100%;height:100%'
  host.prepend(canvas)
  const isLight = () => document.documentElement.dataset.theme === 'light'
  const applyFinish = () => {
    canvas.style.filter = isLight() ? 'invert(1) hue-rotate(180deg)' : ''
  }
  applyFinish()

  let renderer: WebGPURenderer
  let mod: SceneModule
  try {
    const { WebGPURenderer: Renderer } = await import('three/webgpu')
    renderer = new Renderer({ canvas, antialias: false, alpha: false })
    await renderer.init()
    mod = await cymatics.load()
  } catch (err) {
    // No WebGPU or WebGL2: leave the host as it was.
    canvas.remove()
    throw err
  }

  const narrow = () => window.matchMedia('(max-width: 900px)').matches
  const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)')

  let scene: SceneInstance | null = null
  let builtWith = ''
  let generation = 0
  let disposed = false
  let raf = 0
  let last = 0
  let time = 0
  let visible = true
  let settleLeft = SETTLE_SECONDS
  const audio = emptyFeatures()

  /** What the scene renders with: the store's params plus what the hero owns. */
  function frameParams(s: HeroState): ParamValues {
    const chassis = cssColor('--chassis', '#101010')
    const count = (Number(s.scene.particleCount) || 60000) * (options.particles ?? 1)
    return {
      ...s.scene,
      ...options.scene,
      particleCount: Math.round(narrow() ? count * s.landing.mobileParticles : count),
      // Light finish: the canvas is inverted (applyFinish), so draw on chassis' inverse.
      backgroundColor: isLight() ? invertHex(chassis) : chassis,
      zoom: 1,
      paused: false,
    }
  }

  function size() {
    const dpr = Math.min(window.devicePixelRatio || 1, MAX_DPR)
    const w = Math.max(1, host.clientWidth)
    const h = Math.max(1, host.clientHeight)
    renderer.setPixelRatio(dpr)
    renderer.setSize(w, h, false)
    scene?.resize(Math.round(w * dpr), Math.round(h * dpr))
  }

  async function build() {
    const params = frameParams(heroStore.get())
    const key = [...REBUILD_KEYS].map((k) => `${k}=${String(params[k])}`).join('&')
    if (scene && key === builtWith) return
    builtWith = key
    const gen = ++generation
    scene?.dispose()
    scene = null
    size()
    const created = await mod.createScene({
      renderer,
      canvas,
      width: Math.round(host.clientWidth * renderer.getPixelRatio()),
      height: Math.round(host.clientHeight * renderer.getPixelRatio()),
      params,
    })
    // A newer build (or teardown) started while this one compiled.
    if (disposed || gen !== generation) created.dispose()
    else scene = created
  }

  function frame(now: number) {
    raf = 0
    if (disposed) return
    const dt = last ? Math.min((now - last) / 1000, 0.1) : 1 / 60
    last = now
    time += dt
    const s = heroStore.get()
    audio.hz = options.hz ? options.hz(time) : knobToHz(s.knob, s.landing)
    scene?.update({ dt, time, params: frameParams(s), audio })
    if (reducedMotion.matches) settleLeft -= dt
    schedule()
  }

  function schedule() {
    const running = visible && !document.hidden && (!reducedMotion.matches || settleLeft > 0)
    if (running && !raf && !disposed) raf = requestAnimationFrame(frame)
    if (!running) last = 0
  }

  const wake = () => {
    settleLeft = SETTLE_SECONDS
    schedule()
  }

  const unsubscribe = heroStore.subscribe(() => {
    void build()
    wake()
  })
  const resizeObserver = new ResizeObserver(() => {
    size()
    wake()
  })
  resizeObserver.observe(host)
  const intersection = new IntersectionObserver(([entry]) => {
    visible = entry?.isIntersecting ?? true
    schedule()
  })
  intersection.observe(host)
  const themeObserver = new MutationObserver(() => {
    applyFinish()
    wake()
  })
  themeObserver.observe(document.documentElement, { attributeFilter: ['data-theme'] })
  document.addEventListener('visibilitychange', schedule)

  await build()
  schedule()

  return () => {
    disposed = true
    if (raf) cancelAnimationFrame(raf)
    unsubscribe()
    resizeObserver.disconnect()
    intersection.disconnect()
    themeObserver.disconnect()
    document.removeEventListener('visibilitychange', schedule)
    scene?.dispose()
    renderer.dispose()
    canvas.remove()
  }
}
