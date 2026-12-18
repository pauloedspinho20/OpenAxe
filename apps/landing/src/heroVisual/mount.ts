/**
 * Hero: the logo becomes a LogoKnob that sets the frequency of the VISUALS
 * Cymatics scene running behind the hero. Without JS the static logo and the
 * grid background stay; without WebGPU/WebGL2, or on a software renderer (no
 * real GPU), the knob still turns over the
 * grid. The tuning panel (./TunePanel.tsx) is not mounted; its comment says
 * how to bring it back.
 */
import { createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'

import { HeroKnob } from '../../../web/src/visuals/hero/HeroKnob'
import { hasHardwareGpu } from '../../../web/src/visuals/hero/gpu'
import { heroStore } from '../../../web/src/visuals/hero/settings'

export function initHeroVisual() {
  const hero = document.getElementById('hero')
  const stage = hero?.querySelector<HTMLElement>('.hero-logo-stage')
  const visual = hero?.querySelector<HTMLElement>('.hero-visual')
  if (!hero || !stage || !visual) return

  const knobHost = document.createElement('div')
  knobHost.className = 'hero-knob-host'
  stage.append(knobHost)
  const knobRoot: Root = createRoot(knobHost)
  knobRoot.render(createElement(HeroKnob))
  hero.classList.add('hero--knob')

  const applyCssVars = () => {
    const { opacity, scrim } = heroStore.get().landing
    hero.style.setProperty('--hero-visual-opacity', String(opacity))
    hero.style.setProperty('--hero-scrim', String(scrim))
  }
  applyCssVars()
  heroStore.subscribe(applyCssVars)

  // Software rendering (no real GPU): keep the grid, don't load three.js.
  if (!hasHardwareGpu()) return

  void import('../../../web/src/visuals/hero/background')
    .then(({ startHeroBackground }) => startHeroBackground(visual))
    .then(() => hero.classList.add('hero--live'))
    .catch((err: unknown) => {
      // No WebGPU or WebGL2: keep the grid.
      console.warn('Hero background unavailable:', err)
    })
}
