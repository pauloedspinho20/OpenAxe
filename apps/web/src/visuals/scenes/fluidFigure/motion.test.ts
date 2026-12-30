import * as THREE from 'three'
import { beforeEach, describe, expect, it } from 'vitest'

import { ParamReader } from '../../sceneParams'
import { defaultParams } from '../../types'
import { fluidFigure } from './definition'
import { CELL_COUNT, PROFILE_SIZE, bakeProfiles } from './figure'
import { FigureMotion } from './motion'

const FPS = 60
const VIEW = { halfHeight: 1, aspect: 1.6, cameraY: 0 }

let params: ParamReader
let motion: FigureMotion

const use = (values: Record<string, string | number | boolean>) =>
  params.set({ ...defaultParams(fluidFigure), ...values })

/** Plays `perSecond` picks a second, or stays silent for 0. */
function play(seconds: number, perSecond: number) {
  for (let i = 0; i < seconds * FPS; i++) {
    const sincePick = perSecond ? (i / FPS) % (1 / perSecond) : 0
    const onset = perSecond ? Math.exp(-sincePick / 0.1) : 0
    motion.update({ dt: 1 / FPS, onset, activity: perSecond ? 1 : 0, ...VIEW }, 1)
  }
}

beforeEach(() => {
  params = new ParamReader(fluidFigure.params, defaultParams(fluidFigure))
  motion = new FigureMotion(params)
})

describe('fluid figure motion', () => {
  it('moves one beat per pick, then calms down in silence', () => {
    play(1, 0)
    expect(motion.calm).toBe(1)
    play(4, 2)
    expect(motion.beat).toBeCloseTo(8, 1)
    expect(motion.calm).toBe(0)
    play(3, 0)
    expect(motion.beat).toBeCloseTo(8, 3)
    expect(motion.calm).toBe(1)
  })

  it('does not shake the head on fast runs', () => {
    play(4, 12)
    expect(motion.beat).toBeLessThan(4 / 0.28 + 1)
    expect(motion.beat).toBeGreaterThan(8)
  })

  it('keeps the tempo without any sound', () => {
    use({ style: 'tempo', bpm: 120 })
    play(3, 0)
    expect(motion.beat).toBeCloseTo(6, 5)
    expect(motion.calm).toBe(0)
  })

  it('looks towards the pointer while it moves', () => {
    use({ style: 'calm' })
    for (let i = 0; i < 60; i++) {
      motion.movePointer(0.8, 0)
      play(1 / FPS, 0)
    }
    expect(motion.neckRotation.y).toBeGreaterThan(0.3)
  })

  it('keeps every cell finite through a dropped frame', () => {
    const cells = Array.from({ length: CELL_COUNT }, () => new THREE.Vector4())
    play(1, 3)
    motion.update({ dt: 0.1, onset: 1, activity: 1, ...VIEW }, 1)
    play(1, 3)
    motion.placeCells(cells)
    for (const c of cells) {
      expect(c.toArray().every(Number.isFinite)).toBe(true)
      expect(c.w).toBeGreaterThan(0)
    }
  })
})

it('bakes finite figure profiles', () => {
  const data = bakeProfiles()
  expect(data).toHaveLength(PROFILE_SIZE * 2 * 4)
  expect(data.every(Number.isFinite)).toBe(true)
})
