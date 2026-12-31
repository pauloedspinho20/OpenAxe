import { describe, expect, it } from 'vitest'

import { newAttack } from '../audio/attack'
import { emptyFeatures } from '../audio/features'
import type { AudioGesture, ScenePointerEvent } from '../types'
import { AUDIO_POINTER_ID, AudioPointer, type AudioPointerTrigger } from './AudioPointer'

const DT = 1 / 60
const SIZE = { width: 1200, height: 800 }

function rig(gesture: AudioGesture | undefined, trigger: AudioPointerTrigger = 'both') {
  const events: ScenePointerEvent[] = []
  const pointer = new AudioPointer((e) => events.push(e))
  pointer.setSettings({ trigger, strength: 1 })
  const run = (seconds: number, volume: number, onset = 0, paused = false) => {
    for (let t = 0; t < seconds; t += DT) {
      pointer.update(DT, { ...emptyFeatures(), volume, onset }, gesture, SIZE, paused)
      onset *= Math.exp(-DT / 0.16)
    }
  }
  const real = (type: ScenePointerEvent['type'], x = 100, y = 100) =>
    pointer.real({ type, id: 1, x, y }, gesture)
  return { events, run, real, types: () => new Set(events.map((e) => e.type)) }
}

const travel = (events: ScenePointerEvent[]) =>
  events.slice(1).reduce((sum, e, i) => sum + Math.abs(e.x - events[i]!.x), 0)

describe('newAttack', () => {
  it('finds soft attacks and ones that land before the last has faded', () => {
    expect(newAttack(0.4, 0)).toBe(0.4)
    expect(newAttack(1, 0.6)).toBe(1)
    expect(newAttack(0.55, 0.6)).toBe(0)
  })
})

describe('AudioPointer', () => {
  it('drags while a note rings and lets go when it stops', () => {
    const { events, run } = rig('turn')
    run(0.5, 0.8, 1)
    expect(events[0]!.type).toBe('down')
    expect(events.at(-1)!.type).toBe('move')
    expect(travel(events)).toBeGreaterThan(50)
    run(1.5, 0)
    expect(events.at(-1)!.type).toBe('up')
    expect(events.every((e) => e.id === AUDIO_POINTER_ID)).toBe(true)
  })

  it('reacts to a soft pick, and more to a hard one', () => {
    const soft = rig('turn', 'attack')
    const hard = rig('turn', 'attack')
    soft.run(0.5, 0, 0.4)
    hard.run(0.5, 0, 1)
    expect(travel(soft.events)).toBeGreaterThan(10)
    expect(travel(hard.events)).toBeGreaterThan(travel(soft.events) * 2)
  })

  it('follows only the chosen trigger', () => {
    const volume = rig('turn', 'volume')
    volume.run(0.3, 0, 1)
    expect(volume.events).toHaveLength(0)
    const attack = rig('turn', 'attack')
    attack.run(0.3, 1)
    expect(attack.events).toHaveLength(0)
    const off = rig('turn', 'off')
    off.run(0.3, 1, 1)
    expect(off.events).toHaveLength(0)
  })

  it('stays still in silence, when paused, and without a gesture', () => {
    for (const g of ['turn', 'sway', 'stir'] as const) {
      const silent = rig(g)
      silent.run(1, 0)
      silent.run(1, 1, 1, true)
      expect(silent.events, g).toHaveLength(0)
    }
    const none = rig(undefined)
    none.run(1, 1, 1)
    expect(none.events).toHaveLength(0)
  })

  it('sways back to exactly where it began', () => {
    const { events, run } = rig('sway')
    run(2, 0.9, 1)
    expect(travel(events)).toBeGreaterThan(50)
    run(6, 0)
    expect(events.at(-1)).toMatchObject({ type: 'up', x: events[0]!.x, y: events[0]!.y })
  })

  it('stirs inside the canvas without pressing, then leaves', () => {
    const { events, run, types } = rig('stir')
    run(20, 1, 1)
    for (const e of events) {
      expect(e.x).toBeGreaterThan(0)
      expect(e.x).toBeLessThan(SIZE.width)
      expect(e.y).toBeGreaterThan(0)
      expect(e.y).toBeLessThan(SIZE.height)
    }
    run(2, 0)
    expect(events.at(-1)!.type).toBe('leave')
    expect(types()).toEqual(new Set(['move', 'leave']))
  })

  it('lets go for the real mouse and takes over again later', () => {
    const { events, run, real } = rig('turn')
    run(0.2, 1)
    real('down')
    expect(events.at(-1)!.type).toBe('up')
    const count = events.length
    run(1, 1, 1)
    expect(events).toHaveLength(count)
    real('up')
    run(2, 1)
    expect(events.length).toBeGreaterThan(count)
  })

  it('goes back to a mouse resting on the canvas instead of leaving', () => {
    const { events, run, real } = rig('stir')
    real('move', 300, 200)
    run(3, 1)
    run(1, 0)
    expect(events.at(-1)).toMatchObject({ type: 'move', x: 300, y: 200 })
  })
})
