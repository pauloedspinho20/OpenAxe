import { describe, expect, it } from 'vitest'
import { evaluateRigMapping, type CameraRigMapping } from './rigControl'
import {
  applyHomography,
  buildFretOverlayLines,
  fretToU,
  imageToNeckHomography,
  neckToImageHomography,
  NeckDriftMonitor,
  projectFrettingHand,
  uToFret,
  type NeckCalibration,
} from './neckTracker'
import {
  checkChordFingering,
  checkSingleNoteFingering,
  pitchCandidatePositions,
} from './fingeringCheck'
import {
  decodeGuitarKeypoints,
  keypointsToGuitarMotion,
  keypointsToNeckCalibration,
} from './guitarModel'
import { capturePostureBaseline, evaluatePosture } from './postureObserver'
import { findScene } from '../visuals/registry'
import type { HandLandmarks, Point3D } from './types'

const RECT_NECK: NeckCalibration = {
  corners: {
    nutLow: { x: 0.2, y: 0.4 },
    nutHigh: { x: 0.2, y: 0.5 },
    fret12Low: { x: 0.6, y: 0.4 },
    fret12High: { x: 0.6, y: 0.5 },
  },
  stringCount: 6,
  maxFrets: 24,
  calibratedAt: 1000,
  source: 'manual',
}

describe('Phase 4: RIG camera control (R1, R5)', () => {
  it('evaluates range, inversion, and response curves with full float precision', () => {
    const base: CameraRigMapping = {
      id: 'm1',
      blockId: 'b1',
      paramKey: 'cutoff',
      paramLabel: 'Filter · Cutoff',
      featureId: 'mouthOpen',
      min: 0.2,
      max: 0.8,
      invert: false,
      curve: 'linear',
    }
    expect(evaluateRigMapping(base, 0)).toBeCloseTo(0.2, 4)
    expect(evaluateRigMapping(base, 0.5)).toBeCloseTo(0.5, 4)
    expect(evaluateRigMapping(base, 1)).toBeCloseTo(0.8, 4)
    expect(evaluateRigMapping({ ...base, invert: true }, 0.25)).toBeCloseTo(0.65, 4)
    expect(evaluateRigMapping({ ...base, curve: 'expo' }, 0.5)).toBeCloseTo(0.275, 4)
  })
})

describe('Phase 5: THEORY neck homography & audio-video fingering fusion (T1–T7)', () => {
  it('round-trips equal-temperament fret coordinates and 4-point homography', () => {
    expect(fretToU(0)).toBeCloseTo(0, 5)
    expect(fretToU(12)).toBeCloseTo(1, 5)
    expect(uToFret(fretToU(5))).toBeCloseTo(5, 4)
    expect(uToFret(fretToU(12))).toBeCloseTo(12, 4)

    const H = imageToNeckHomography(RECT_NECK.corners)!
    const Hinv = neckToImageHomography(RECT_NECK.corners)!
    expect(H).not.toBeNull()
    expect(Hinv).not.toBeNull()

    const fret12LowUV = applyHomography(H, RECT_NECK.corners.fret12Low)
    expect(fret12LowUV.x).toBeCloseTo(1, 4)
    expect(fret12LowUV.y).toBeCloseTo(0, 4)

    const back = applyHomography(Hinv, fret12LowUV)
    expect(back.x).toBeCloseTo(0.6, 4)
    expect(back.y).toBeCloseTo(0.4, 4)

    const overlay = buildFretOverlayLines(RECT_NECK)
    expect(overlay).toHaveLength(25)
  })

  it('projects fretting fingertips onto exact string/fret and monitors neck drift', () => {
    const Hinv = neckToImageHomography(RECT_NECK.corners)!
    // Place index fingertip (landmark 8) in the middle of fret 5 on string 1 (low E)
    const uFret5 = (fretToU(4) + fretToU(5)) * 0.5
    const pt = applyHomography(Hinv, { x: uFret5, y: 0 })
    const landmarks: Point3D[] = Array.from({ length: 21 }, () => ({ x: pt.x, y: pt.y, z: 0 }))
    const hand: HandLandmarks = { landmarks, handedness: 'Left', score: 0.92 }

    const tips = projectFrettingHand(hand, RECT_NECK)
    expect(tips).toHaveLength(4)
    expect(tips[0]!.finger).toBe(1)
    expect(tips[0]!.fret).toBe(5)
    expect(tips[0]!.string).toBe(1)
    expect(tips[0]!.inBounds).toBe(true)

    const drift = new NeckDriftMonitor()
    expect(drift.update(tips)).toBe(false)
    const outTips = tips.map((t) => ({ ...t, inBounds: false }))
    let lost = false
    for (let i = 0; i < 50; i++) lost = drift.update(outTips)
    expect(lost).toBe(true)
  })

  it('fuses audio pitch with video fingertips and never counts "not_sure" as a miss (T3, T4)', () => {
    // A2 = MIDI 45 -> string 1 fret 5 OR string 2 fret 0
    const cands = pitchCandidatePositions(45)
    expect(cands).toContainEqual({ string: 1, fret: 5 })
    expect(cands).toContainEqual({ string: 2, fret: 0 })

    // Correct position + finger
    const ok = checkSingleNoteFingering({
      expected: { string: 1, fret: 5, finger: 1 },
      detectedMidiNote: 45,
      fingertips: [
        { finger: 1, string: 1, fret: 5, confidence: 0.9, inBounds: true, u: 0.5, v: 0 },
      ],
    })
    expect(ok.verdict).toBe('correct')
    expect(ok.countsAsMiss).toBe(false)

    // Right position, wrong finger
    const wrongFinger = checkSingleNoteFingering({
      expected: { string: 1, fret: 5, finger: 1 },
      detectedMidiNote: 45,
      fingertips: [
        { finger: 3, string: 1, fret: 5, confidence: 0.9, inBounds: true, u: 0.5, v: 0 },
      ],
    })
    expect(wrongFinger.verdict).toBe('wrong_finger')
    expect(wrongFinger.countsAsMiss).toBe(true)

    // Low confidence -> "not_sure" and NEVER counts as a miss
    const unsure = checkSingleNoteFingering({
      expected: { string: 1, fret: 5, finger: 1 },
      detectedMidiNote: 45,
      fingertips: [
        { finger: 1, string: 1, fret: 5, confidence: 0.2, inBounds: true, u: 0.5, v: 0 },
      ],
    })
    expect(unsure.verdict).toBe('not_sure')
    expect(unsure.countsAsMiss).toBe(false)
  })

  it('verifies chord shapes from video with optional polyphonic confirmation (T7)', () => {
    const res = checkChordFingering({
      expectedNotes: [
        { string: 2, fret: 2, finger: 2 },
        { string: 3, fret: 2, finger: 3 },
      ],
      fingertips: [
        { finger: 2, string: 2, fret: 2, confidence: 0.85, inBounds: true, u: 0.2, v: 0.2 },
        { finger: 3, string: 3, fret: 2, confidence: 0.85, inBounds: true, u: 0.2, v: 0.4 },
      ],
      detectedMidiNotes: [47, 52],
    })
    expect(res.verdict).toBe('correct')
    expect(res.countsAsMiss).toBe(false)
  })
})

describe('Phase 6: Guitar keypoint model & auto-calibration (G1–G3)', () => {
  it('decodes 11 keypoints, auto-calibrates when confident, and extracts guitar motion', () => {
    const raw = new Float32Array([
      0.2,
      0.4,
      0.9, // nutLow
      0.2,
      0.48,
      0.9, // nutHigh
      0.5,
      0.44,
      0.88, // fret12Low
      0.5,
      0.52,
      0.88, // fret12High
      0.65,
      0.48,
      0.85, // fretboardEnd
      0.8,
      0.55,
      0.9, // bridge
      0.1,
      0.38,
      0.8, // headstockTip
      0.7,
      0.35,
      0.7, // body 1
      0.9,
      0.38,
      0.7, // body 2
      0.9,
      0.7,
      0.7, // body 3
      0.7,
      0.68,
      0.7, // body 4
    ])
    const kp = decodeGuitarKeypoints(raw)!
    expect(kp).not.toBeNull()
    expect(kp.bodyOutline).toHaveLength(4)
    expect(kp.score).toBeGreaterThan(0.8)

    const autoCal = keypointsToNeckCalibration(kp)
    expect(autoCal?.source).toBe('auto')
    expect(autoCal?.corners.nutLow.x).toBeCloseTo(0.2, 4)

    const motion = keypointsToGuitarMotion(kp, null, 0.033)
    expect(motion.neckAngle).toBeGreaterThan(0.5)
    expect(motion.guitarMotion).toBe(0)
  })
})

describe('Phase 7: Posture observer & Player Outline scene (T8, V6)', () => {
  it('emits non-medical observations only when deviating from personal baseline', () => {
    const restingLandmarks = {
      frettingHand: null,
      pickingHand: null,
      headCenter: null,
      shoulders: [
        { x: 0.35, y: 0.55, z: 0 },
        { x: 0.65, y: 0.55, z: 0 },
      ] as [Point3D, Point3D],
    }
    const baseline = capturePostureBaseline(restingLandmarks)
    expect(baseline).not.toBeNull()
    expect(evaluatePosture(restingLandmarks, baseline)).toEqual([])

    const hunched = {
      ...restingLandmarks,
      shoulders: [
        { x: 0.35, y: 0.46, z: 0 },
        { x: 0.65, y: 0.46, z: 0 },
      ] as [Point3D, Point3D],
    }
    const obs = evaluatePosture(hunched, baseline)
    expect(obs).toHaveLength(1)
    expect(obs[0]!.id).toBe('shoulders')
  })

  it('registers the Player Outline visual scene in the registry (V6)', () => {
    const scene = findScene('player-outline')
    expect(scene.id).toBe('player-outline')
    expect(scene.params.length).toBeGreaterThan(0)
  })
})
