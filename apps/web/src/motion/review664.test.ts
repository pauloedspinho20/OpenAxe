/** Regressions from the review of the camera control PR (#664). */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { useGraphStore } from '../state/graphStore'
import { useMotionStore } from '../state/motionStore'
import { emptyFeatures } from '../visuals/audio/features'
import { Modulator } from '../visuals/modulation'
import type { ParamValues } from '../visuals/types'
import { applyCalibration, buildCalibrationFromSamples } from './calibration'
import { cameraController, tasksForSettings } from './cameraController'
import { checkChordFingering, checkSingleNoteFingering } from './fingeringCheck'
import { GestureDetector } from './gestures'
import { MotionEngine } from './motionEngine'
import { tipsForStringCount, type ProjectedFingertip } from './neckTracker'
import { installNetworkGuard, isSameOriginUrl } from './networkGuard'
import { NodDetector } from './nodDetector'
import { evaluatePosture } from './postureObserver'
import { applyReadyMadeRigSetup, dispatchRigMotionFrame, resetRigDispatch } from './rigControl'
import type { HandLandmarks, Point3D, VisionBackend } from './types'

const ORIGIN = { href: 'http://localhost:5173/worker.js', origin: 'http://localhost:5173' }

function hand(
  handedness: 'Left' | 'Right',
  wrist: { x: number; y: number },
  open: boolean,
): HandLandmarks {
  const landmarks: Point3D[] = Array.from({ length: 21 }, () => ({ ...wrist, z: 0 }))
  for (const [pip, tip] of [
    [6, 8],
    [10, 12],
    [14, 16],
    [18, 20],
  ] as const) {
    landmarks[pip] = { x: wrist.x, y: wrist.y - 0.11, z: 0 }
    landmarks[tip] = { x: wrist.x, y: wrist.y - (open ? 0.22 : 0.06), z: 0 }
  }
  return { landmarks, handedness, score: 0.95 }
}

const tip = (
  finger: 1 | 2 | 3 | 4,
  string: number,
  fret: number,
  confidence = 0.9,
): ProjectedFingertip => ({
  finger,
  string,
  fret,
  confidence,
  inBounds: true,
  u: 0,
  v: (string - 1) / 5,
})

describe('network guard', () => {
  it('lets through our own files and refuses the MediaPipe metrics host', async () => {
    expect(isSameOriginUrl('/mediapipe/models/x.task', ORIGIN)).toBe(true)
    expect(isSameOriginUrl('https://odml.pa.googleapis.com/v1/log', ORIGIN)).toBe(false)

    const realFetch = vi.fn(() => Promise.resolve(new Response('ok')))
    const open = vi.fn()
    class Xhr {
      open(...args: unknown[]) {
        open(...args)
      }
    }
    const scope = {
      location: ORIGIN,
      fetch: realFetch as unknown as typeof fetch,
      XMLHttpRequest: Xhr as unknown as typeof XMLHttpRequest,
    }
    installNetworkGuard(scope)
    await scope.fetch('/mediapipe/models/x.task')
    expect(realFetch).toHaveBeenCalledTimes(1)
    await expect(scope.fetch('https://odml.pa.googleapis.com/v1/log')).rejects.toThrow(/Blocked/)
    expect(realFetch).toHaveBeenCalledTimes(1)
    const xhr = new scope.XMLHttpRequest()
    expect(() => xhr.open('POST', 'https://odml.pa.googleapis.com/v1/log')).toThrow(/Blocked/)
    expect(open).not.toHaveBeenCalled()
  })
})

describe('camera start and stop', () => {
  const stopTrack = vi.fn()
  const stream = () => {
    const track = { stop: stopTrack, onended: null }
    return { getTracks: () => [track], getVideoTracks: () => [track] } as unknown as MediaStream
  }
  const getUserMedia = vi.fn<() => Promise<MediaStream>>()
  const backend = (): VisionBackend => ({
    init: () => Promise.resolve({ backend: 'GPU', missingModels: [], errors: [] }),
    setTasks: () => Promise.resolve(null),
    detect: () => new Promise(() => {}),
    dispose: () => {},
  })

  beforeEach(() => {
    stopTrack.mockClear()
    getUserMedia.mockReset()
    vi.stubGlobal('navigator', {
      ...navigator,
      mediaDevices: { getUserMedia, enumerateDevices: () => Promise.resolve([]) },
    })
    vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue()
    vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => {})
    cameraController.setBackendFactory(backend)
  })
  afterEach(() => {
    cameraController.stop()
    cameraController.setBackendFactory(null)
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
  })

  it('turns the camera off when Stop is pressed before it finished opening', async () => {
    let grant!: (s: MediaStream) => void
    getUserMedia.mockReturnValue(new Promise((resolve) => (grant = resolve)))
    const started = cameraController.start()
    cameraController.stop()
    grant(stream())
    expect(await started).toBe(false)
    expect(stopTrack).toHaveBeenCalled()
    expect(useMotionStore.getState().status).toBe('off')
  })

  it('opens the camera once when Start is pressed twice', async () => {
    getUserMedia.mockImplementation(() => Promise.resolve(stream()))
    const both = await Promise.all([cameraController.start(), cameraController.start()])
    expect(both).toEqual([true, true])
    expect(getUserMedia).toHaveBeenCalledTimes(1)
  })

  it('releases the camera when the video cannot play', async () => {
    getUserMedia.mockImplementation(() => Promise.resolve(stream()))
    vi.spyOn(HTMLMediaElement.prototype, 'play').mockRejectedValue(new Error('no'))
    expect(await cameraController.start()).toBe(false)
    expect(stopTrack).toHaveBeenCalled()
    expect(useMotionStore.getState().status).toBe('error')
  })

  it('runs every model a screen or a setting needs, and no other', () => {
    cameraController.requestTasks('visuals', ['pose'])
    expect(useMotionStore.getState().activeTasks).toEqual(['pose'])
    cameraController.requestTasks('setup', ['face'])
    expect([...useMotionStore.getState().activeTasks].sort()).toEqual(['face', 'pose'])
    cameraController.requestTasks('visuals', null)
    expect(useMotionStore.getState().activeTasks).toEqual(['face'])
    cameraController.requestTasks('setup', null)

    const base = useMotionStore.getState()
    expect(tasksForSettings({ ...base, postureObservationsEnabled: true })).toContain('pose')
    expect(
      tasksForSettings({
        ...base,
        rigMappings: [
          {
            id: 'a',
            blockId: 'b',
            paramKey: 'mix',
            paramLabel: 'Mix',
            featureId: 'leanForward',
            min: 0,
            max: 1,
            invert: false,
            curve: 'linear',
          },
        ],
      }),
    ).toEqual(['pose'])
  })
})

describe('gestures while playing', () => {
  const hold = (hands: HandLandmarks[], fretting: HandLandmarks | null) => {
    const d = new GestureDetector({ holdMs: 500 })
    d.update(0, hands, 0, fretting)
    const out = d.update(600, hands, 0, fretting)
    return Object.values(out)
      .filter((g) => g.triggered)
      .map((g) => g.id)
  }

  it('ignores the fretting hand, whatever shape it is in', () => {
    for (const open of [true, false]) {
      const h = hand('Left', { x: 0.7, y: 0.45 }, open)
      expect(hold([h], h)).toEqual([])
    }
  })

  it('ignores a strumming hand low in the picture', () => {
    expect(hold([hand('Right', { x: 0.4, y: 0.65 }, false)], null)).toEqual([])
  })

  it('reports one gesture for a raised open hand', () => {
    expect(hold([hand('Right', { x: 0.4, y: 0.25 }, true)], null)).toEqual(['raisedHand'])
    expect(hold([hand('Right', { x: 0.4, y: 0.45 }, true)], null)).toEqual(['openPalm'])
  })
})

describe('nod detector', () => {
  const run = (fps: number, pitchAt: (sec: number) => number, seconds = 3) => {
    const d = new NodDetector()
    let nods = 0
    for (let i = 0; i < seconds * fps; i++) if (d.update(pitchAt(i / fps), (i * 1000) / fps)) nods++
    return nods
  }
  const nodAt1s = (t: number) => (t > 1 && t < 1.5 ? 0.35 * Math.sin((t - 1) * 2 * Math.PI) : 0)

  it('finds one nod at any frame rate', () => {
    for (const fps of [15, 24, 30]) expect(run(fps, nodAt1s)).toBe(1)
  })
  it('does not take looking down at the neck for a nod', () => {
    expect(run(30, (t) => (t > 1 ? 0.4 : 0))).toBe(0)
    expect(run(30, (t) => (t > 0.5 && t < 2 ? 0.4 : 0))).toBe(0)
  })
})

describe('centred movements', () => {
  it('puts the learned rest position in the middle', () => {
    const cal = { min: 0.3, rest: 0.4, max: 0.8 }
    expect(applyCalibration(0.4, cal, true)).toBeCloseTo(0.5)
    expect(applyCalibration(0.3, cal, true)).toBeCloseTo(0)
    expect(applyCalibration(0.8, cal, true)).toBeCloseTo(1)
    const learned = buildCalibrationFromSamples({
      headYaw: [...Array<number>(20).fill(0.45), ...Array<number>(60).fill(0.9), 0.2],
    })
    expect(learned.headYaw?.rest).toBeCloseTo(0.45)
  })

  it('leaves a scene alone when the player sits straight, and goes both ways', () => {
    const params = [
      {
        type: 'number' as const,
        key: 'x',
        label: 'X',
        group: 'G',
        min: 0,
        max: 1,
        step: 0.01,
        default: 0.5,
      },
    ]
    const routes = [
      {
        id: 'r',
        param: 'x',
        source: 'headYaw' as const,
        amount: 0.4,
        curve: 'linear' as const,
        attack: 0,
        release: 0,
        enabled: true,
      },
    ]
    const at = (yaw: number) => {
      const face = {
        landmarks: [{ x: 0.5, y: 0.5, z: 0 }],
        blendshapes: {},
        yaw,
        pitch: 0,
        roll: 0,
        score: 0.9,
      }
      const frame = new MotionEngine().process({ timestampMs: 0, hands: [], face, pose: null })
      const out: ParamValues = {}
      new Modulator().apply(params, { x: 0.5 }, routes, emptyFeatures(), 0.016, out, frame)
      return out.x as number
    }
    expect(at(0)).toBeCloseTo(0.5)
    expect(at(-0.65)).toBeCloseTo(0.9)
    expect(at(0.65)).toBeCloseTo(0.1)
  })
})

describe('RIG control', () => {
  const setBlocks = (blocks: unknown[]) =>
    useGraphStore.setState({ blocks: blocks as never, edges: [] })
  beforeEach(() => {
    resetRigDispatch()
    useMotionStore.setState({ rigMappings: [], rigArmed: false })
  })

  it('does not point a ready-made setup at an unrelated block', () => {
    setBlocks([
      { id: 'r', kind: 'reverb', col: 0, row: 0, bypass: false, params: { damping: 0.5 } },
    ])
    expect(applyReadyMadeRigSetup('mouth-wah').ok).toBe(false)
    expect(useMotionStore.getState().rigMappings).toEqual([])
  })

  it('uses the knob the setup is about', () => {
    setBlocks([
      { id: 'a', kind: 'amp', col: 0, row: 0, bypass: false, params: { bass: 0 } },
      { id: 'f', kind: 'filter', col: 1, row: 0, bypass: false, params: {} },
    ])
    for (const id of ['mouth-wah', 'head-tilt-volume', 'neck-up-boost'] as const) {
      expect(applyReadyMadeRigSetup(id).ok).toBe(true)
    }
    const targets = useMotionStore.getState().rigMappings.map((m) => `${m.blockId}:${m.paramKey}`)
    expect(targets).toEqual(['f:frequency', 'a:output_level', 'a:input_level'])
  })

  it('writes a knob only while armed and only when the movement changes', () => {
    setBlocks([{ id: 'f', kind: 'filter', col: 0, row: 0, bypass: false, params: {} }])
    applyReadyMadeRigSetup('mouth-wah')
    const write = vi.spyOn(useGraphStore.getState(), 'setBlockParams')
    const engine = new MotionEngine()
    const frame = { ...engine.emptyFrame(), active: true }
    dispatchRigMotionFrame(frame)
    expect(write).not.toHaveBeenCalled()
    useMotionStore.setState({ rigArmed: true })
    dispatchRigMotionFrame(frame)
    dispatchRigMotionFrame(frame)
    expect(write).toHaveBeenCalledTimes(1)
    write.mockRestore()
  })
})

describe('fingering check', () => {
  it('accepts any of the places a scale shows for the note', () => {
    // E4: string 6 open, string 5 fret 5, string 4 fret 9.
    const res = checkSingleNoteFingering({
      expected: [
        { string: 5, fret: 5 },
        { string: 4, fret: 9 },
      ],
      detectedMidiNote: 64,
      fingertips: [tip(1, 4, 9)],
    })
    expect(res.verdict).toBe('correct')
  })

  it('says "not sure" unless a fingertip is exactly at the wrong place', () => {
    const expected = { string: 5, fret: 5 }
    const at = (string: number, fret: number) =>
      checkSingleNoteFingering({
        expected,
        detectedMidiNote: 64,
        fingertips: [tip(1, string, fret)],
      })
    expect(at(4, 9).verdict).toBe('wrong_position')
    expect(at(3, 9)).toMatchObject({ verdict: 'not_sure', countsAsMiss: false })
  })

  it('does not count a chord as wrong when fingers are hidden or barred', () => {
    const c = [
      { string: 2, fret: 3 },
      { string: 3, fret: 2 },
      { string: 5, fret: 1 },
    ]
    expect(
      checkChordFingering({ expectedNotes: c, fingertips: [tip(3, 2, 3), tip(2, 3, 2)] }),
    ).toMatchObject({ verdict: 'not_sure', countsAsMiss: false })

    const f = [
      { string: 1, fret: 1 },
      { string: 2, fret: 3 },
      { string: 3, fret: 3 },
      { string: 4, fret: 2 },
      { string: 5, fret: 1 },
      { string: 6, fret: 1 },
    ]
    expect(
      checkChordFingering({
        expectedNotes: f,
        fingertips: [tip(1, 1, 1), tip(2, 4, 2), tip(3, 2, 3), tip(4, 3, 3)],
      }).verdict,
    ).toBe('correct')
  })

  it('counts strings for the instrument on screen', () => {
    expect(tipsForStringCount([tip(1, 6, 3)], 4)[0]!.string).toBe(4)
    expect(tipsForStringCount([tip(1, 6, 3)], 7)[0]!.string).toBe(7)
  })
})

describe('posture', () => {
  it('never compares with something that was not seen when the baseline was taken', () => {
    const baseline = { wristBendDeg: null, shoulderY: null, fingerExtension: 1.2, capturedAt: 0 }
    expect(
      evaluatePosture(
        {
          frettingHand: null,
          pickingHand: null,
          headCenter: null,
          shoulders: [
            { x: 0.3, y: 0.2, z: 0 },
            { x: 0.6, y: 0.2, z: 0 },
          ],
        },
        baseline,
      ),
    ).toEqual([])
  })
})
