import { PerspectiveCamera, Vector2, Vector3 } from 'three'
import { describe, expect, it } from 'vitest'

import { ParamReader } from '../../sceneParams'
import { holoFish } from './definition'
import { Pulse, Swimmer } from './swim'

const DT = 1 / 60

function makeSwimmer() {
  const p = new ParamReader(holoFish.params, {})
  const camera = new PerspectiveCamera(p.num('fov'), 1.6, 0.1, 100)
  camera.position.z = p.num('distance')
  camera.updateMatrixWorld()
  return { swimmer: new Swimmer(camera, p), camera }
}

describe('Swimmer', () => {
  it('stays in view, upright and finite over a long swim', () => {
    const { swimmer, camera } = makeSwimmer()
    let inView = 0
    const frames = 60 * 120
    for (let i = 0; i < frames; i++) {
      swimmer.step(DT, null)
      const up = new Vector3(0, 1, 0).applyQuaternion(swimmer.heading)
      expect(up.y).toBeGreaterThan(0.5)
      const at = swimmer.position.clone().project(camera)
      if (Math.abs(at.x) < 1.1 && Math.abs(at.y) < 1.1) inView++
    }
    expect(inView / frames).toBeGreaterThan(0.95)
  })

  it('gathers round the pointer', () => {
    const { swimmer, camera } = makeSwimmer()
    const mean = new Vector2()
    const pointer = new Vector2(0.6, 0)
    for (let i = 0; i < 60 * 70; i++) {
      swimmer.step(DT, pointer)
      if (i < 600) continue
      const at = swimmer.position.clone().project(camera)
      mean.x += at.x / 3600
    }
    expect(mean.x).toBeGreaterThan(0.2)
  })
})

describe('Pulse', () => {
  it('opens, closes and rests until its next turn', () => {
    const pulse = new Pulse({ rise: 0.1, hold: 0.1, fall: 0.1, repeatChance: 0, gap: 0 }, 1)
    const seen = Array.from({ length: 90 }, () => pulse.step(DT, 100))
    expect(seen.slice(0, 55).every((v) => v === 0)).toBe(true)
    expect(Math.max(...seen)).toBe(1)
    expect(seen.at(-1)).toBe(0)
  })
})
