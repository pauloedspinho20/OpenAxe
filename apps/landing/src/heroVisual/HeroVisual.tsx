/**
 * Hero island: the logo becomes a LogoKnob that sets the frequency of the
 * VISUALS Cymatics scene running behind the hero. Without JS the static logo
 * and the grid background stay; without WebGPU/WebGL2, or on a software
 * renderer (no real GPU), the knob still turns over the grid.
 *
 * Mounted by Hero.astro as `client:only="react"`, so it never renders on the
 * server and the static logo is what crawlers and no-JS visitors see.
 */
import { lazy, Suspense, useEffect } from 'react'

import { HeroKnob } from '../../../web/src/visuals/hero/HeroKnob'
import { hasHardwareGpu } from '../../../web/src/visuals/hero/gpu'
import { heroStore } from '../../../web/src/visuals/hero/settings'

const DevTunePanel = import.meta.env.DEV
  ? lazy(() => import('./TunePanel').then((m) => ({ default: m.TunePanel })))
  : null

export default function HeroVisual() {
  useEffect(() => {
    const hero = document.getElementById('hero')
    const visual = hero?.querySelector<HTMLElement>('.hero-visual')
    if (!hero || !visual) return

    hero.classList.add('hero--knob')

    const applyCssVars = () => {
      const { opacity, scrim } = heroStore.get().landing
      hero.style.setProperty('--hero-visual-opacity', String(opacity))
      hero.style.setProperty('--hero-scrim', String(scrim))
    }
    applyCssVars()
    const unsubscribe = heroStore.subscribe(applyCssVars)

    // Software rendering (no real GPU): keep the grid, don't load three.js.
    let stopBackground: (() => void) | undefined
    let cancelled = false
    if (hasHardwareGpu()) {
      void import('../../../web/src/visuals/hero/background')
        .then(({ startHeroBackground }) => startHeroBackground(visual))
        .then((stop) => {
          if (cancelled) {
            stop()
            return
          }
          stopBackground = stop
          hero.classList.add('hero--live')
        })
        .catch((err: unknown) => {
          // No WebGPU or WebGL2: keep the grid.
          console.warn('Hero background unavailable:', err)
        })
    }

    return () => {
      cancelled = true
      unsubscribe()
      stopBackground?.()
      hero.classList.remove('hero--knob', 'hero--live')
    }
  }, [])

  const tuneRequested =
    import.meta.env.DEV &&
    typeof window !== 'undefined' &&
    new URLSearchParams(window.location.search).has('tune')

  return (
    <>
      <div className="hero-knob-host">
        <HeroKnob />
      </div>
      {DevTunePanel && (
        <Suspense fallback={null}>
          <DevTunePanel defaultOpen={tuneRequested} />
        </Suspense>
      )}
    </>
  )
}
