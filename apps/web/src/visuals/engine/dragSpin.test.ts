import { Vector3 } from 'three'
import { describe, expect, it } from 'vitest'

import { DragSpin } from './dragSpin'

const OPTIONS = { sensitivity: 0.01, damping: 3 }
const DT = 1 / 60
const front = (s: DragSpin) => new Vector3(0, 0, 1).applyQuaternion(s.quat)

function drag(s: DragSpin, dx: number, dy: number) {
  s.pointer({ type: 'down', id: 1, x: 0, y: 0 })
  for (let i = 1; i <= 10; i++) {
    s.pointer({ type: 'move', id: 1, x: (dx * i) / 10, y: (dy * i) / 10 })
    s.update(DT, OPTIONS)
  }
}

describe('DragSpin', () => {
  it('moves the front of the object with the pointer', () => {
    const right = new DragSpin()
    drag(right, 80, 0)
    expect(front(right).x).toBeGreaterThan(0.1)
    const down = new DragSpin()
    drag(down, 0, 80)
    expect(front(down).y).toBeLessThan(-0.1)
  })

  it('glides after release and comes to rest', () => {
    const s = new DragSpin()
    drag(s, 40, 0)
    const released = front(s).x
    s.pointer({ type: 'up', id: 1, x: 40, y: 0 })
    for (let i = 0; i < 600; i++) s.update(DT, OPTIONS)
    const rested = s.quat.clone()
    expect(front(s).x).toBeGreaterThan(released)
    s.update(DT, OPTIONS)
    expect(s.quat.angleTo(rested)).toBeLessThan(1e-3)
  })

  it('ignores hovering and other pointers', () => {
    const s = new DragSpin()
    s.pointer({ type: 'move', id: 1, x: 90, y: 0 })
    s.update(DT, OPTIONS)
    s.pointer({ type: 'down', id: 1, x: 0, y: 0 })
    s.pointer({ type: 'move', id: 2, x: 90, y: 0 })
    s.update(DT, OPTIONS)
    expect(front(s).x).toBeCloseTo(0)
  })

  it('eases back to the resting pose on reset', () => {
    const s = new DragSpin()
    drag(s, 80, 30)
    s.reset()
    for (let i = 0; i < 300; i++) s.update(DT, OPTIONS)
    expect(front(s).z).toBeCloseTo(1, 3)
  })
})
