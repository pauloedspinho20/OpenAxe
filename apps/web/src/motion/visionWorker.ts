/// <reference lib="webworker" />
/**
 * Vision inference worker (PRD §8.1, §8.3, §9 A1–A3).
 *
 * Runs MediaPipe Tasks Vision strictly from self-hosted WASM and model assets
 * (`wasmBaseUrl`, `modelsBaseUrl`) — never fetches from external CDNs.
 * Loads only the tasks currently needed (hands, face, pose).
 */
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
    forVisionTasks(wasmRoot: string): Promise<unknown>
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
let modelsBase = ''
let handLandmarker: HandLandmarkerLike | null = null
let faceLandmarker: FaceLandmarkerLike | null = null
let poseLandmarker: PoseLandmarkerLike | null = null
let activeTasks = new Set<VisionTask>()
let lastTimestampMs = -1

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

async function ensureTaskLoaded(task: VisionTask, missingModels: string[]): Promise<void> {
  if (!mpModule || !fileset) return
  const modelUrl = joinUrl(modelsBase, MODEL_FILES[task])

  if (task === 'hands' && !handLandmarker) {
    if (!(await checkLocalModel(modelUrl))) {
      missingModels.push(MODEL_FILES.hands)
      return
    }
    handLandmarker = await mpModule.HandLandmarker.createFromOptions(fileset, {
      baseOptions: { modelAssetPath: modelUrl, delegate: 'GPU' },
      runningMode: 'VIDEO',
      numHands: 2,
      minHandDetectionConfidence: 0.5,
      minHandPresenceConfidence: 0.5,
      minTrackingConfidence: 0.5,
    })
  } else if (task === 'face' && !faceLandmarker) {
    if (!(await checkLocalModel(modelUrl))) {
      missingModels.push(MODEL_FILES.face)
      return
    }
    faceLandmarker = await mpModule.FaceLandmarker.createFromOptions(fileset, {
      baseOptions: { modelAssetPath: modelUrl, delegate: 'GPU' },
      runningMode: 'VIDEO',
      numFaces: 1,
      outputFaceBlendshapes: true,
      outputFacialTransformationMatrixes: true,
    })
  } else if (task === 'pose' && !poseLandmarker) {
    if (!(await checkLocalModel(modelUrl))) {
      missingModels.push(MODEL_FILES.pose)
      return
    }
    poseLandmarker = await mpModule.PoseLandmarker.createFromOptions(fileset, {
      baseOptions: { modelAssetPath: modelUrl, delegate: 'GPU' },
      runningMode: 'VIDEO',
      numPoses: 1,
    })
  }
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
    const missingModels: string[] = []
    try {
      wasmBase = msg.wasmBaseUrl
      modelsBase = msg.modelsBaseUrl
      activeTasks = new Set(msg.tasks)
      if (!mpModule) {
        mpModule = (await import('@mediapipe/tasks-vision')) as unknown as VisionModule
      }
      if (!fileset) {
        fileset = await mpModule.FilesetResolver.forVisionTasks(wasmBase)
      }
      for (const task of activeTasks) {
        await ensureTaskLoaded(task, missingModels)
      }
      self.postMessage({
        type: 'initResult',
        id: msg.id,
        ok: true,
        backend: 'mediapipe-worker',
        missingModels,
      })
    } catch {
      // Degrade gracefully when WASM/models cannot initialize (e.g. headless CI)
      // so the camera preview and UI remain usable without external requests.
      self.postMessage({
        type: 'initResult',
        id: msg.id,
        ok: true,
        backend: 'unavailable',
        missingModels: [...activeTasks].map((t) => MODEL_FILES[t]),
      })
    }
    return
  }

  if (msg.type === 'setTasks') {
    const missingModels: string[] = []
    try {
      activeTasks = new Set(msg.tasks)
      for (const task of activeTasks) {
        await ensureTaskLoaded(task, missingModels)
      }
      self.postMessage({ type: 'setTasksResult', id: msg.id, ok: true, missingModels })
    } catch (err) {
      self.postMessage({
        type: 'setTasksResult',
        id: msg.id,
        ok: false,
        error: err instanceof Error ? err.message : String(err),
      })
    }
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

      const frame: VisionFrame = { timestampMs: msg.timestampMs, hands, face, pose }
      self.postMessage({ type: 'detectResult', id: msg.id, ok: true, frame })
    } catch (err) {
      self.postMessage({
        type: 'detectResult',
        id: msg.id,
        ok: false,
        error: err instanceof Error ? err.message : String(err),
      })
    } finally {
      bitmap.close()
    }
  }
}
