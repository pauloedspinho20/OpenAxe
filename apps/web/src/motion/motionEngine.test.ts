import { describe, expect, it } from 'vitest'
import { OneEuroFilter } from './oneEuroFilter'
import { applyCalibration, buildCalibrationFromSamples } from './calibration'
import { GestureDetector } from './gestures'
import { MotionEngine } from './motionEngine'
import type { HandLandmarks, Point3D, VisionFrame } from './types'
import { Modulator } from '../visuals/modulation'
import { emptyFeatures } from '../visuals/audio/features'
import { SCENE_MOTION_PRESETS } from '../visuals/motionPresets'
import { findScene } from '../visuals/registry'
import { isModulatable, type ParamValues } from '../visuals/types'

function makeHand(handedness: 'Left' | 'Right', wrist: Point3D, extended: boolean): HandLandmarks {
  const landmarks: Point3D[] = Array.from({ length: 21 }, () => ({ ...wrist }))
  // Palm reference (middle MCP)
  landmarks[9] = { x: wrist.x, y: wrist.y - 0.1, z: 0 }
  // Thumb & index tips
  landmarks[4] = { x: wrist.x + 0.04, y: wrist.y - 0.08, z: 0 }
  const tipOffset = extended ? 0.22 : 0.06
  const pipOffset = 0.11
  for (const [pip, tip, dx] of [
    [6, 8, -0.04],
    [10, 12, 0],
    [14, 16, 0.04],
    [18, 20, 0.08],
  ] as const) {
    landmarks[pip] = { x: wrist.x + dx, y: wrist.y - pipOffset, z: 0 }
    landmarks[tip] = { x: wrist.x + dx, y: wrist.y - tipOffset, z: 0 }
  }
  return { landmarks, handedness, score: 0.95 }
}

describe('OneEuroFilter', () => {
  it('stays steady (<1% drift) on tiny jitter at rest and tracks fast steps', () => {
    const filter = new OneEuroFilter(1.2, 0.5)
    let min = Infinity
    let max = -Infinity
    for (let i = 0; i < 60; i++) {
      const jitter = 0.5 + (i % 2 === 0 ? 0.004 : -0.004)
      const out = filter.filter(jitter, i / 30)
      if (i > 10) {
        min = Math.min(min, out)
        max = Math.max(max, out)
      }
    }
    expect(max - min).toBeLessThan(0.01)

    // Fast movement toward 1.0 responds quickly
    const afterJump = filter.filter(1.0, 2.05)
    expect(afterJump).toBeGreaterThan(0.6)
  })
})

describe('calibration', () => {
  it('maps calibrated ranges to 0..1 and builds ranges from samples', () => {
    expect(applyCalibration(0.5, { min: 0.2, max: 0.8, rest: 0.5 })).toBeCloseTo(0.5, 4)
    expect(applyCalibration(0.2, { min: 0.2, max: 0.8, rest: 0.5 })).toBeCloseTo(0, 4)
    expect(applyCalibration(0.8, { min: 0.2, max: 0.8, rest: 0.5 })).toBeCloseTo(1, 4)

    const cal = buildCalibrationFromSamples({
      mouthOpen: [0.05, 0.2, 0.5, 0.75],
      headYaw: [0.5, 0.51, 0.5], // too narrow -> omitted
    })
    expect(cal.mouthOpen).toBeDefined()
    expect(cal.mouthOpen?.min).toBeCloseTo(0.05, 4)
    expect(cal.mouthOpen?.max).toBeCloseTo(0.75, 4)
    expect(cal.headYaw).toBeUndefined()
  })
})

describe('GestureDetector', () => {
  it('requires full hold duration, fires once, and respects cooldown', () => {
    const detector = new GestureDetector({ holdMs: 500, cooldownMs: 1000 })
    const openHand = makeHand('Right', { x: 0.5, y: 0.5, z: 0 }, true)

    // Brief flicker (200ms) never triggers
    expect(detector.update(0, [openHand], 0).openPalm.triggered).toBe(false)
    expect(detector.update(200, [openHand], 0).openPalm.triggered).toBe(false)
    expect(detector.update(200, [openHand], 0).openPalm.progress).toBeCloseTo(0.4, 1)

    // Reaching 500ms fires once
    const atHold = detector.update(520, [openHand], 0).openPalm
    expect(atHold.triggered).toBe(true)
    expect(atHold.progress).toBe(1)

    // Holding longer does NOT re-trigger
    expect(detector.update(700, [openHand], 0).openPalm.triggered).toBe(false)

    // Releasing and re-raising inside cooldown does NOT trigger
    detector.update(800, [], 0)
    expect(detector.update(900, [openHand], 0).openPalm.triggered).toBe(false)
    expect(detector.update(1450, [openHand], 0).openPalm.triggered).toBe(false)

    // After cooldown expires (520 + 1000 = 1520), a fresh hold triggers again
    detector.update(1550, [], 0)
    detector.update(1600, [openHand], 0)
    expect(detector.update(2150, [openHand], 0).openPalm.triggered).toBe(true)
  })
})

describe('MotionEngine', () => {
  it('replays recorded landmarks deterministically and supports left-handed role swap', () => {
    const frame: VisionFrame = {
      timestampMs: 1000,
      hands: [
        makeHand('Left', { x: 0.25, y: 0.6, z: 0 }, true),
        makeHand('Right', { x: 0.75, y: 0.4, z: 0 }, false),
      ],
      face: {
        landmarks: [{ x: 0.5, y: 0.3, z: 0 }],
        blendshapes: {
          jawOpen: 0.8,
          browInnerUp: 0.6,
          browOuterUpLeft: 0.6,
          browOuterUpRight: 0.6,
        },
        yaw: 0.325,
        pitch: 0,
        roll: 0,
        score: 0.95,
      },
      pose: null,
    }

    const eng1 = new MotionEngine({ leftHanded: false })
    const eng2 = new MotionEngine({ leftHanded: false })
    const out1 = eng1.process(frame)
    const out2 = eng2.process(frame)
    expect(out1.features).toEqual(out2.features)
    expect(out1.features.mouthOpen).toBeCloseTo(0.8, 2)
    // Turned to the player's left; left hand near the body end of the neck.
    expect(out1.features.headYaw).toBeLessThan(0.3)
    expect(out1.features.fretHandPosition).toBeCloseTo(0.75, 2)

    const lefty = new MotionEngine({ leftHanded: true })
    const outLefty = lefty.process(frame)
    expect(outLefty.features.fretHandPosition).toBeCloseTo(0.75, 2)
  })

  it('eases smoothly to rest or holds value when tracking is lost (M8)', () => {
    const engRest = new MotionEngine({ lostBehavior: 'rest' })
    const engHold = new MotionEngine({ lostBehavior: 'hold' })

    const activeFrame: VisionFrame = {
      timestampMs: 0,
      hands: [],
      face: {
        landmarks: [{ x: 0.5, y: 0.5, z: 0 }],
        blendshapes: { jawOpen: 0.9 },
        yaw: 0,
        pitch: 0,
        roll: 0,
        score: 0.95,
      },
      pose: null,
    }
    const empty: VisionFrame = { timestampMs: 100, hands: [], face: null, pose: null }

    const firstRest = engRest.process(activeFrame)
    const afterLostRest = engRest.process(empty)
    expect(afterLostRest.features.mouthOpen).toBeLessThan(firstRest.features.mouthOpen)
    expect(afterLostRest.features.mouthOpen).toBeGreaterThan(0.1) // smooth ease, no instant jump to 0

    const firstHold = engHold.process(activeFrame)
    const afterLostHold = engHold.process(empty)
    expect(afterLostHold.features.mouthOpen).toBeCloseTo(firstHold.features.mouthOpen, 4)
  })
})

describe('VISUALS motion modulation (V1, V2, V4)', () => {
  it('rests at zero effect when camera is off, and modulates when active', () => {
    const mod = new Modulator()
    const params = [
      {
        type: 'number' as const,
        key: 'wobble',
        label: 'Wobble',
        group: 'FX',
        min: 0,
        max: 1,
        step: 0.01,
        default: 0.2,
      },
    ]
    const base: ParamValues = { wobble: 0.2 }
    const routes = [
      {
        id: 'r1',
        param: 'wobble',
        source: 'mouthOpen' as const,
        amount: 0.5,
        curve: 'linear' as const,
        attack: 0,
        release: 0,
        enabled: true,
      },
    ]

    const out: ParamValues = {}
    // Camera off -> zero effect
    mod.apply(params, base, routes, emptyFeatures(), 0.016, out, undefined)
    expect(out.wobble).toBeCloseTo(0.2, 4)

    // Camera active with mouthOpen = 0.8 -> +0.4 on [0..1] range => 0.6
    const engine = new MotionEngine()
    const motionFrame = engine.process({
      timestampMs: 100,
      hands: [],
      face: {
        landmarks: [{ x: 0.5, y: 0.5, z: 0 }],
        blendshapes: { jawOpen: 0.8 },
        yaw: 0,
        pitch: 0,
        roll: 0,
        score: 0.9,
      },
      pose: null,
    })
    mod.reset()
    mod.apply(params, base, routes, emptyFeatures(), 0.016, out, motionFrame)
    expect(out.wobble).toBeCloseTo(0.6, 2)
  })

  it('has valid starting motion presets targeting modulatable params on 3 scenes', () => {
    const sceneIds = Object.keys(SCENE_MOTION_PRESETS)
    expect(sceneIds.length).toBeGreaterThanOrEqual(3)
    for (const id of sceneIds) {
      const def = findScene(id)
      expect(def).toBeDefined()
      const validKeys = new Set(def!.params.filter(isModulatable).map((p) => p.key))
      for (const route of SCENE_MOTION_PRESETS[id]!) {
        expect(validKeys.has(route.param)).toBe(true)
      }
    }
  })
})
