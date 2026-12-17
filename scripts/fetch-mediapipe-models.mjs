#!/usr/bin/env node
/**
 * Downloads self-hosted MediaPipe Tasks Vision `.task` models into
 * `apps/web/public/mediapipe/models/` so the app never makes external network
 * requests while camera tracking runs (PRD §8.3, §8.5).
 *
 * Usage:
 *   node scripts/fetch-mediapipe-models.mjs
 */
import { createWriteStream, existsSync, mkdirSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { pipeline } from 'node:stream/promises'
import { fileURLToPath } from 'node:url'

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)))
const OUT_DIR = join(ROOT, 'apps', 'web', 'public', 'mediapipe', 'models')

const MODELS = [
  {
    name: 'hand_landmarker.task',
    url: 'https://storage.googleapis.com/mediapipe-models/hand_landmarker/hand_landmarker/float16/1/hand_landmarker.task',
  },
  {
    name: 'face_landmarker.task',
    url: 'https://storage.googleapis.com/mediapipe-models/face_landmarker/face_landmarker/float16/1/face_landmarker.task',
  },
  {
    name: 'pose_landmarker_lite.task',
    url: 'https://storage.googleapis.com/mediapipe-models/pose_landmarker/pose_landmarker_lite/float16/1/pose_landmarker_lite.task',
  },
]

mkdirSync(OUT_DIR, { recursive: true })

for (const model of MODELS) {
  const dest = join(OUT_DIR, model.name)
  if (existsSync(dest)) {
    console.log(`skip ${model.name} (already present)`)
    continue
  }
  console.log(`downloading ${model.name}...`)
  const res = await fetch(model.url)
  if (!res.ok || !res.body) {
    throw new Error(`Failed to fetch ${model.url}: ${res.status} ${res.statusText}`)
  }
  await pipeline(res.body, createWriteStream(dest))
  console.log(`saved ${dest}`)
}
