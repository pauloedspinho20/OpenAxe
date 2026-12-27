/// <reference lib="webworker" />
/**
 * Vision inference worker (PRD §8.1, §8.3, §9 A1–A3).
 *
 * Runs MediaPipe Tasks Vision strictly from self-hosted WASM and model assets
 * (`wasmBaseUrl`, `modelsBaseUrl`) — never fetches from external CDNs.
 * Loads only the tasks currently needed (hands, face, pose).
 */
import { installNetworkGuard } from './networkGuard'
import type {
  FaceLandmarks,
  HandLandmarks,
  Point3D,
  PoseLandmarks,
  VisionFrame,
  VisionTask,
} from './types'

interface InitMsg {
  type: 'init'
  id: number
  tasks: VisionTask[]
  wasmBaseUrl: string
  modelsBaseUrl: string
}

interface SetTasksMsg {
  type: 'setTasks'
  id: number
  tasks: VisionTask[]
}

interface DetectMsg {
  type: 'detect'
  id: number
  bitmap: ImageBitmap
  timestampMs: number
}

interface DisposeMsg {
  type: 'dispose'
}

type WorkerInMsg = InitMsg | SetTasksMsg | DetectMsg | DisposeMsg

interface VisionModule {
  FilesetResolver: {
    forVisionTasks(wasmRoot: string, useModule?: boolean): Promise<unknown>
  }
  HandLandmarker: {
    createFromOptions(fileset: unknown, opts: Record<string, unknown>): Promise<HandLandmarkerLike>
  }
  FaceLandmarker: {
    createFromOptions(fileset: unknown, opts: Record<string, unknown>): Promise<FaceLandmarkerLike>
  }
  PoseLandmarker: {
    createFromOptions(fileset: unknown, opts: Record<string, unknown>): Promise<PoseLandmarkerLike>
  }
}

interface HandLandmarkerLike {
  detectForVideo(
    source: ImageBitmap,
    timestampMs: number,
  ): {
    landmarks?: Array<Array<{ x: number; y: number; z: number }>>
    handedness?: Array<Array<{ categoryName?: string; score?: number }>>
  }
  close(): void
}

interface FaceLandmarkerLike {
  detectForVideo(
    source: ImageBitmap,
    timestampMs: number,
  ): {
    faceLandmarks?: Array<Array<{ x: number; y: number; z: number }>>
    faceBlendshapes?: Array<{ categories?: Array<{ categoryName: string; score: number }> }>
    facialTransformationMatrixes?: Array<{ data?: number[] | Float32Array }>
  }
  close(): void
}

interface PoseLandmarkerLike {
  detectForVideo(
    source: ImageBitmap,
    timestampMs: number,
  ): {
    landmarks?: Array<Array<{ x: number; y: number; z: number; visibility?: number }>>
  }
  close(): void
}

let mpModule: VisionModule | null = null
let fileset: unknown = null
let wasmBase = ''
let moduleFactory: unknown = null
let modelsBase = ''
let handLandmarker: HandLandmarkerLike | null = null
let faceLandmarker: FaceLandmarkerLike | null = null
let poseLandmarker: PoseLandmarkerLike | null = null
let activeTasks = new Set<VisionTask>()
let lastTimestampMs = -1
const delegates: Partial<Record<VisionTask, 'GPU' | 'CPU'>> = {}

// Before MediaPipe is imported: its metrics logger must never reach the network.
installNetworkGuard(self as unknown as Parameters<typeof installNetworkGuard>[0])

const MODEL_FILES: Record<VisionTask, string> = {
  hands: 'hand_landmarker.task',
  face: 'face_landmarker.task',
  pose: 'pose_landmarker_lite.task',
}

function joinUrl(base: string, file: string): string {
  return base.endsWith('/') ? `${base}${file}` : `${base}/${file}`
}

async function checkLocalModel(url: string): Promise<boolean> {
  try {
    const res = await fetch(url, { method: 'HEAD' })
    if (!res.ok) return false
    // Vite dev / SPA servers return 200 text/html for missing static files.
    const ct = res.headers.get('content-type') ?? ''
    if (ct.includes('text/html')) return false
    return true
  } catch {
    return false
  }
}

interface LoadReport {
  missingModels: string[]
  errors: string[]
}

const TASK_OPTIONS: Record<VisionTask, Record<string, unknown>> = {
  hands: {
    numHands: 2,
    minHandDetectionConfidence: 0.5,
    minHandPresenceConfidence: 0.5,
    minTrackingConfidence: 0.5,
  },
  face: { numFaces: 1, outputFaceBlendshapes: true, outputFacialTransformationMatrixes: true },
  pose: { numPoses: 1 },
}

/**
 * MediaPipe takes its runtime from `self.ModuleFactory` and clears it after
 * every model, expecting the loader script to set it again. An ES module only
 * runs once, so without this the second model fails with "ModuleFactory not set".
 */
async function provideModuleFactory(): Promise<void> {
  if (!moduleFactory) {
    const url = (fileset as { wasmLoaderPath: string }).wasmLoaderPath
    const href = new URL(url, self.location.href).href
    moduleFactory = ((await import(/* @vite-ignore */ href)) as { default: unknown }).default
  }
  ;(self as unknown as { ModuleFactory: unknown }).ModuleFactory = moduleFactory
}

/** GPU first; a browser or webview without usable GPU support falls back to the CPU. */
async function createOnBestDelegate<T>(
  task: VisionTask,
  modelUrl: string,
  create: (options: Record<string, unknown>) => Promise<T>,
): Promise<T> {
  const options = (delegate: 'GPU' | 'CPU') => ({
    baseOptions: { modelAssetPath: modelUrl, delegate },
    runningMode: 'VIDEO',
    ...TASK_OPTIONS[task],
  })
  try {
    await provideModuleFactory()
    const created = await create(options('GPU'))
    delegates[task] = 'GPU'
    return created
  } catch (gpuError) {
    console.warn(`[motion] ${task}: GPU unavailable, using the CPU`, gpuError)
    await provideModuleFactory()
    const created = await create(options('CPU'))
    delegates[task] = 'CPU'
    return created
  }
}

async function ensureTaskLoaded(task: VisionTask, report: LoadReport): Promise<void> {
  if (!mpModule || !fileset) return
  if (task === 'hands' ? handLandmarker : task === 'face' ? faceLandmarker : poseLandmarker) return
  const mp = mpModule
  const modelUrl = joinUrl(modelsBase, MODEL_FILES[task])
  if (!(await checkLocalModel(modelUrl))) {
    report.missingModels.push(MODEL_FILES[task])
    return
  }
  try {
    if (task === 'hands') {
      handLandmarker = await createOnBestDelegate(task, modelUrl, (o) =>
        mp.HandLandmarker.createFromOptions(fileset, o),
      )
    } else if (task === 'face') {
      faceLandmarker = await createOnBestDelegate(task, modelUrl, (o) =>
        mp.FaceLandmarker.createFromOptions(fileset, o),
      )
    } else {
      poseLandmarker = await createOnBestDelegate(task, modelUrl, (o) =>
        mp.PoseLandmarker.createFromOptions(fileset, o),
      )
    }
  } catch (err) {
    // One model failing must not take the others down.
    report.errors.push(`${task}: ${errorText(err)}`)
  }
}

async function loadActiveTasks(): Promise<LoadReport> {
  const report: LoadReport = { missingModels: [], errors: [] }
  for (const task of activeTasks) await ensureTaskLoaded(task, report)
  return report
}

/** "GPU", "CPU", "GPU + CPU", or "unavailable" when no model loaded. */
function backendName(): string {
  const used = [...new Set(Object.values(delegates))]
  return used.length > 0 ? used.join(' + ') : 'unavailable'
}

function errorText(err: unknown): string {
  return err instanceof Error ? err.message : String(err)
}

function extractEulerFromMatrix(data: number[] | Float32Array | undefined): {
  yaw: number
  pitch: number
  roll: number
} {
  if (!data || data.length < 16) return { yaw: 0, pitch: 0, roll: 0 }
  // 4x4 column-major rotation matrix
  const m00 = data[0] ?? 1
  const m10 = data[1] ?? 0
  const m20 = data[2] ?? 0
  const m21 = data[6] ?? 0
  const m22 = data[10] ?? 1
  const yaw = Math.asin(Math.max(-1, Math.min(1, -m20)))
  const pitch = Math.atan2(m21, m22)
  const roll = Math.atan2(m10, m00)
  return { yaw, pitch, roll }
}

function disposeAll(): void {
  handLandmarker?.close()
  handLandmarker = null
  faceLandmarker?.close()
  faceLandmarker = null
  poseLandmarker?.close()
  poseLandmarker = null
  activeTasks.clear()
  lastTimestampMs = -1
}

self.onmessage = async (event: MessageEvent<WorkerInMsg>) => {
  const msg = event.data
  if (msg.type === 'dispose') {
    disposeAll()
    return
  }

  if (msg.type === 'init') {
    let report: LoadReport = { missingModels: [], errors: [] }
    try {
      wasmBase = msg.wasmBaseUrl
      modelsBase = msg.modelsBaseUrl
      activeTasks = new Set(msg.tasks)
      if (!mpModule) {
        mpModule = (await import('@mediapipe/tasks-vision')) as unknown as VisionModule
      }
      if (!fileset) {
        // `true`: the ES-module build of the runtime. The classic build defines
        // a global through importScripts(), which a module worker doesn't have.
        fileset = await mpModule.FilesetResolver.forVisionTasks(wasmBase, true)
      }
      report = await loadActiveTasks()
    } catch (err) {
      // The preview stays usable; the UI shows why nothing is tracked.
      report.errors.push(errorText(err))
    }
    self.postMessage({
      type: 'initResult',
      id: msg.id,
      ok: true,
      backend: backendName(),
      ...report,
    })
    return
  }

  if (msg.type === 'setTasks') {
    activeTasks = new Set(msg.tasks)
    const report = await loadActiveTasks()
    self.postMessage({
      type: 'setTasksResult',
      id: msg.id,
      ok: true,
      backend: backendName(),
      ...report,
    })
    return
  }

  if (msg.type === 'detect') {
    const { bitmap } = msg
    // MediaPipe VIDEO mode requires strictly increasing integer timestamps.
    const ts = Math.max(Math.round(msg.timestampMs), lastTimestampMs + 1)
    lastTimestampMs = ts

    const hands: HandLandmarks[] = []
    let face: FaceLandmarks | null = null
    let pose: PoseLandmarks | null = null

    try {
      if (activeTasks.has('hands') && handLandmarker) {
        const res = handLandmarker.detectForVideo(bitmap, ts)
        const lmList = res.landmarks ?? []
        const hdList = res.handedness ?? []
        for (let i = 0; i < lmList.length; i++) {
          const rawHand = lmList[i]!
          const cat = hdList[i]?.[0]
          hands.push({
            landmarks: rawHand.map((p): Point3D => ({ x: p.x, y: p.y, z: p.z })),
            handedness: cat?.categoryName === 'Left' ? 'Left' : 'Right',
            score: cat?.score ?? 0.8,
          })
        }
      }

      if (activeTasks.has('face') && faceLandmarker) {
        const res = faceLandmarker.detectForVideo(bitmap, ts)
        const rawFace = res.faceLandmarks?.[0]
        if (rawFace && rawFace.length > 0) {
          const blendshapes: Record<string, number> = {}
          const cats = res.faceBlendshapes?.[0]?.categories ?? []
          for (const c of cats) blendshapes[c.categoryName] = c.score
          const { yaw, pitch, roll } = extractEulerFromMatrix(
            res.facialTransformationMatrixes?.[0]?.data,
          )
          face = {
            landmarks: rawFace.map((p): Point3D => ({ x: p.x, y: p.y, z: p.z })),
            blendshapes,
            yaw,
            pitch,
            roll,
            score: 0.9,
          }
        }
      }

      if (activeTasks.has('pose') && poseLandmarker) {
        const res = poseLandmarker.detectForVideo(bitmap, ts)
        const rawPose = res.landmarks?.[0]
        if (rawPose && rawPose.length > 0) {
          pose = {
            landmarks: rawPose.map((p): Point3D => ({
              x: p.x,
              y: p.y,
              z: p.z,
              ...(p.visibility !== undefined ? { visibility: p.visibility } : {}),
            })),
            score: 0.85,
          }
        }
      }

      const frame: VisionFrame = {
        timestampMs: msg.timestampMs,
        aspect: bitmap.height > 0 ? bitmap.width / bitmap.height : 1,
        hands,
        face,
        pose,
      }
      self.postMessage({ type: 'detectResult', id: msg.id, ok: true, frame })
    } catch (err) {
      self.postMessage({
        type: 'detectResult',
        id: msg.id,
        ok: false,
        error: errorText(err),
      })
    } finally {
      bitmap.close()
    }
  }
}
