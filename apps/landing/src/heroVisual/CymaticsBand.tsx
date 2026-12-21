/**
 * The VISUALS Cymatics scene behind a home-page band, playing a short score
 * by itself (./bandScores.ts) instead of following the hero's knob. It fills
 * the nearest `[data-cymatics-band]` ancestor and marks it `is-live` once the
 * scene renders, so the band's CSS can fade it in.
 *
 * Starts only when the band comes near the viewport, and the scene pauses
 * itself off screen. No hardware GPU, WebGPU or WebGL2: nothing starts and the
 * band keeps its static background.
 *
 * Mounted with `client:visible`, so its JS is only fetched near the band.
 */
import { useEffect, useRef } from 'react'

import { hasHardwareGpu } from '../../../web/src/visuals/hero/gpu'
import { BAND_SCORES, noteAt, type BandScoreId } from './bandScores'

export interface CymaticsBandProps {
  score: BandScoreId
}

export default function CymaticsBand({ score }: CymaticsBandProps) {
  const hostRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    const host = hostRef.current
    const band = host?.closest<HTMLElement>('[data-cymatics-band]')
    if (!host || !band || !hasHardwareGpu()) return

    const s = BAND_SCORES[score]
    let stop: (() => void) | undefined
    let cancelled = false

    const start = () => {
      void import('../../../web/src/visuals/hero/background')
        .then(({ startHeroBackground }) =>
          startHeroBackground(host, {
            scene: s.scene,
            particles: s.particles,
            hz: (time) => noteAt(s, time).hz,
          }),
        )
        .then((dispose) => {
          if (cancelled) return dispose()
          stop = dispose
          band.classList.add('is-live')
        })
        .catch((err: unknown) => console.warn('Cymatics band unavailable:', err))
    }

    // Start when the band is close; the scene pauses itself off screen after.
    const near = new IntersectionObserver(
      (entries) => {
        if (!entries.some((e) => e.isIntersecting)) return
        near.disconnect()
        start()
      },
      { rootMargin: '300px 0px' },
    )
    near.observe(band)

    return () => {
      cancelled = true
      near.disconnect()
      stop?.()
      band.classList.remove('is-live')
    }
  }, [score])

  return <div ref={hostRef} className="cymatics-band-visual" aria-hidden="true" />
}
