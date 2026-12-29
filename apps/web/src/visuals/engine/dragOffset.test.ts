import { describe, expect, it } from 'vitest'

import { emptyFeatures } from '../audio/features'
import type { ScenePointerEvent } from '../types'
import { AudioPointer } from './AudioPointer'
import { DragOffset, type DragOffsetOptions } from './dragOffset'

const DT = 1 / 60
const canvas = { clientHeight: 500, clientWidth: 800 } as HTMLCanvasElement

function rig(options?: DragOffsetOptions) {
  const drag = new DragOffset(canvas)
  const send = (type: ScenePointerEvent['type'], x: number, y: number, id = 1) =>
    drag.pointer({ type, id, x, y })
  const wait = (seconds: number) => {
    for (let t = 0; t < seconds; t += DT) drag.update(DT, options)
  }
  return { drag, send, wait }
}

describe('DragOffset', () => {
  it('follows the pointer in canvas heights and stays there', () => {
    const { drag, send, wait } = rig()
    send('down', 100, 100)
    send('move', 350, 50)
    wait(1)
    send('up', 350, 50)
    wait(1)
    expect(drag.x).toBeCloseTo(0.5, 2)
    expect(drag.y).toBeCloseTo(0.1, 2)
  })

  it('glides on after a quick release', () => {
    const { drag, send, wait } = rig()
    send('down', 0, 0)
    for (let x = 20; x <= 200; x += 20) {
      send('move', x, 0)
      wait(DT)
    }
    send('up', 200, 0)
    wait(1)
    expect(drag.x).toBeGreaterThan(0.45)
  })

  it('ignores a mouse that only passes over, and other fingers', () => {
    const { drag, send, wait } = rig()
    send('move', 300, 300)
    send('leave', 300, 300)
    wait(0.2)
    send('down', 0, 0)
    send('move', 400, 0, 2)
    wait(0.5)
    expect(drag.x).toBe(0)
  })

  it('keeps to its limits and resets', () => {
    const { drag, send, wait } = rig({ limitX: 0.3 })
    send('down', 0, 0)
    send('move', 800, 0)
    wait(1)
    expect(drag.x).toBeCloseTo(0.3, 3)
    send('up', 800, 0)
    wait(0.1)
    drag.reset()
    wait(2)
    expect(drag.x).toBeCloseTo(0, 3)
  })

  it('is back where it was after playing sways it, even if reset meanwhile', () => {
    const { drag } = rig()
    const pointer = new AudioPointer((e) => drag.pointer(e))
    pointer.setSettings({ trigger: 'both', strength: 1 })
    let furthest = 0
    for (let i = 0; i < 60 * 12; i++) {
      const volume = i < 180 ? 0.9 : 0
      const size = { width: 800, height: 500 }
      pointer.update(DT, { ...emptyFeatures(), volume }, 'sway', size)
      if (i === 100) drag.reset()
      drag.update(DT)
      furthest = Math.max(furthest, Math.abs(drag.x))
    }
    expect(furthest).toBeGreaterThan(0.05)
    expect(drag.x).toBeCloseTo(0, 3)
    expect(drag.y).toBeCloseTo(0, 3)
  })
})
