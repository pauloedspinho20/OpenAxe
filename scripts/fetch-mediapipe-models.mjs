#!/usr/bin/env node
/**
 * Downloads the MediaPipe Tasks Vision models into
 * `apps/web/public/mediapipe/models/`, so the app serves them itself and makes
 * no outside request while the camera runs (PRD §8.3, §8.5).
 *
 * Part of the web build: an app without the models opens the camera and tracks
 * nothing, so a failed download fails the build. Files already there are kept
 * when their checksum matches. To build offline without camera tracking, set
 * OPENAXE_SKIP_VISION_MODELS=1.
 *
 * Usage:
 *   node scripts/fetch-mediapipe-models.mjs
 */
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)))
const OUT_DIR = join(ROOT, 'apps', 'web', 'public', 'mediapipe', 'models')
const BASE = 'https://storage.googleapis.com/mediapipe-models'
const ATTEMPTS = 3

const MODELS = [
  {
    name: 'hand_landmarker.task',
    url: `${BASE}/hand_landmarker/hand_landmarker/float16/1/hand_landmarker.task`,
    sha256: 'fbc2a30080c3c557093b5ddfc334698132eb341044ccee322ccf8bcf3607cde1',
  },
  {
    name: 'face_landmarker.task',
    url: `${BASE}/face_landmarker/face_landmarker/float16/1/face_landmarker.task`,
    sha256: '64184e229b263107bc2b804c6625db1341ff2bb731874b0bcc2fe6544e0bc9ff',
  },
  {
    name: 'pose_landmarker_lite.task',
    url: `${BASE}/pose_landmarker/pose_landmarker_lite/float16/1/pose_landmarker_lite.task`,
    sha256: '59929e1d1ee95287735ddd833b19cf4ac46d29bc7afddbbf6753c459690d574a',
  },
]

const digest = (bytes) => createHash('sha256').update(bytes).digest('hex')

async function download(model) {
  let lastError
  for (let attempt = 1; attempt <= ATTEMPTS; attempt++) {
    try {
      const res = await fetch(model.url)
      if (!res.ok) throw new Error(`${res.status} ${res.statusText}`)
      const bytes = Buffer.from(await res.arrayBuffer())
      if (digest(bytes) !== model.sha256) throw new Error('checksum mismatch')
      return bytes
    } catch (err) {
      lastError = err
    }
  }
  throw new Error(`Failed to fetch ${model.url}: ${lastError.message}`)
}

if (process.env.OPENAXE_SKIP_VISION_MODELS === '1') {
  console.warn('OPENAXE_SKIP_VISION_MODELS=1: this build will not track anything with the camera.')
  process.exit(0)
}

mkdirSync(OUT_DIR, { recursive: true })
for (const model of MODELS) {
  const dest = join(OUT_DIR, model.name)
  if (existsSync(dest) && digest(readFileSync(dest)) === model.sha256) continue
  console.log(`downloading ${model.name}...`)
  const bytes = await download(model)
  // Renamed into place, so an interrupted run never leaves half a model.
  writeFileSync(`${dest}.part`, bytes)
  renameSync(`${dest}.part`, dest)
}
console.log('MediaPipe models ready.')
