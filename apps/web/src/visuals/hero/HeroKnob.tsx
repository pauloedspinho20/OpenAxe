import { useEffect, useRef, useState, useSyncExternalStore } from 'react'
import { LogoKnob } from '@openaxe/ui'

import { heroStore, knobToHz } from './settings'
import styles from './HeroKnob.module.css'

const formatHz = (hz: number) =>
  hz >= 1000 ? `${(hz / 1000).toFixed(2)} kHz` : `${Math.round(hz)} Hz`

/** A random knob position at least this far from the current one. */
const MIN_JUMP = 0.2

function randomTarget(from: number): number {
  let to = Math.random()
  for (let i = 0; i < 8 && Math.abs(to - from) < MIN_JUMP; i++) to = Math.random()
  return to
}

const easeInOut = (t: number) => (t < 0.5 ? 2 * t * t : 1 - (-2 * t + 2) ** 2 / 2)

/**
 * Turns the knob to a random position every `autoRotateEvery` seconds, easing
 * over `autoRotateGlide`, until `stopped`. Off with reduced motion.
 */
function useAutoRotate(stopped: boolean) {
  const every = useSyncExternalStore(
    heroStore.subscribe,
    () => heroStore.get().landing.autoRotateEvery,
  )
  const glide = useSyncExternalStore(
    heroStore.subscribe,
    () => heroStore.get().landing.autoRotateGlide,
  )

  useEffect(() => {
    if (stopped || every <= 0) return
    if (window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) return
    let raf = 0
    const turn = () => {
      cancelAnimationFrame(raf)
      const from = heroStore.get().knob
      const to = randomTarget(from)
      const start = performance.now()
      const step = (now: number) => {
        const t = glide > 0 ? Math.min(1, (now - start) / (glide * 1000)) : 1
        heroStore.setKnob(from + (to - from) * easeInOut(t))
        if (t < 1) raf = requestAnimationFrame(step)
      }
      raf = requestAnimationFrame(step)
    }
    const timer = window.setInterval(turn, every * 1000)
    return () => {
      window.clearInterval(timer)
      cancelAnimationFrame(raf)
    }
  }, [stopped, every, glide])
}

/** Used until the stage has been measured (and where it can't be, e.g. jsdom). */
const FALLBACK_SIZE = 200

/**
 * The logo as the plate's frequency knob; fills its container's width. It
 * turns itself (useAutoRotate) until the user grabs it, then it's theirs for
 * the visit. It turns even when the backdrop can't run (no WebGPU/WebGL2);
 * `live` shows the frequency under it.
 */
export function HeroKnob({ live, className }: { live: boolean; className?: string }) {
  const state = useSyncExternalStore(heroStore.subscribe, heroStore.get)
  const ref = useRef<HTMLDivElement>(null)
  const [size, setSize] = useState(0)
  const [grabbed, setGrabbed] = useState(false)
  useAutoRotate(grabbed)
  // Capture phase: stop before the knob's own handlers move it.
  const grab = () => setGrabbed(true)

  useEffect(() => {
    const el = ref.current
    if (!el) return
    const measure = () => setSize(el.clientWidth || FALLBACK_SIZE)
    measure()
    if (typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(measure)
    observer.observe(el)
    return () => observer.disconnect()
  }, [])

  const hz = knobToHz(state.knob, state.landing)
  return (
    <div
      ref={ref}
      className={`${styles.knob} ${className ?? ''}`}
      onPointerDownCapture={grab}
      onKeyDownCapture={grab}
      onWheelCapture={grab}
    >
      {size > 0 && (
        <LogoKnob
          variant="knob"
          label="Plate frequency"
          description="Turn the logo to change the frequency of the sand plate behind it."
          value={state.knob}
          defaultValue={state.landing.knobStart}
          step={0.005}
          size={size}
          onChange={heroStore.setKnob}
        />
      )}
    </div>
  )
}
