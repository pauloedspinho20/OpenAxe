import * as THREE from 'three'
import type { Point3D } from '../../../motion/types'
import type { SceneContext, SceneFrame, SceneInstance } from '../../types'

const HAND_CONNECTIONS: ReadonlyArray<readonly [number, number]> = [
  [0, 1],
  [1, 2],
  [2, 3],
  [3, 4],
  [0, 5],
  [5, 6],
  [6, 7],
  [7, 8],
  [5, 9],
  [9, 10],
  [10, 11],
  [11, 12],
  [9, 13],
  [13, 14],
  [14, 15],
  [15, 16],
  [13, 17],
  [17, 18],
  [18, 19],
  [19, 20],
  [0, 17],
]

function toWorld(pt: Point3D, scale: number): [number, number, number] {
  // Mirror horizontally to match player perspective and center at origin
  return [(0.5 - pt.x) * 4.2 * scale, (0.5 - pt.y) * 2.8 * scale, -pt.z * 2.0 * scale]
}

export function createScene(ctx: SceneContext): SceneInstance {
  const { renderer, width, height } = ctx
  const scene = new THREE.Scene()
  scene.background = new THREE.Color(0x06080d)

  const camera = new THREE.PerspectiveCamera(45, Math.max(1, width) / Math.max(1, height), 0.1, 50)
  camera.position.set(0, 0, 5)

  const root = new THREE.Group()
  scene.add(root)

  // Head halo ring
  const headGeo = new THREE.TorusGeometry(0.32, 0.018, 12, 48)
  const headMat = new THREE.MeshBasicMaterial({ color: 0x38bdf8 })
  const headRing = new THREE.Mesh(headGeo, headMat)
  root.add(headRing)

  // Shoulder bar + neck guitar beam
  const shoulderPositions = new Float32Array(2 * 3)
  const shoulderGeo = new THREE.BufferGeometry()
  shoulderGeo.setAttribute('position', new THREE.BufferAttribute(shoulderPositions, 3))
  const shoulderMat = new THREE.LineBasicMaterial({ color: 0xa855f7 })
  const shoulderLine = new THREE.Line(shoulderGeo, shoulderMat)
  root.add(shoulderLine)

  const neckPositions = new Float32Array(2 * 3)
  const neckGeo = new THREE.BufferGeometry()
  neckGeo.setAttribute('position', new THREE.BufferAttribute(neckPositions, 3))
  const neckMat = new THREE.LineBasicMaterial({ color: 0xf59e0b })
  const neckLine = new THREE.Line(neckGeo, neckMat)
  root.add(neckLine)

  // Two hand skeletons (21 segments each)
  const makeHandLines = (hex: number) => {
    const arr = new Float32Array(HAND_CONNECTIONS.length * 2 * 3)
    const geo = new THREE.BufferGeometry()
    geo.setAttribute('position', new THREE.BufferAttribute(arr, 3))
    const mat = new THREE.LineBasicMaterial({ color: hex })
    const lines = new THREE.LineSegments(geo, mat)
    root.add(lines)
    return { arr, geo, mat, lines }
  }

  const fretHand = makeHandLines(0x38bdf8)
  const pickHand = makeHandLines(0xf59e0b)

  // Ambient audio-reactive ring backdrop
  const ringGeo = new THREE.RingGeometry(1.4, 1.44, 64)
  const ringMat = new THREE.MeshBasicMaterial({
    color: 0x1e293b,
    side: THREE.DoubleSide,
    transparent: true,
    opacity: 0.65,
  })
  const backdropRing = new THREE.Mesh(ringGeo, ringMat)
  backdropRing.position.z = -0.8
  root.add(backdropRing)

  let orbitPhase = 0
  const tmpColor = new THREE.Color()

  const writeHand = (
    target: ReturnType<typeof makeHandLines>,
    points: Point3D[] | null,
    scale: number,
  ) => {
    if (!points || points.length < 21) {
      target.lines.visible = false
      return
    }
    target.lines.visible = true
    let offset = 0
    for (const [aIdx, bIdx] of HAND_CONNECTIONS) {
      const a = toWorld(points[aIdx]!, scale)
      const b = toWorld(points[bIdx]!, scale)
      target.arr[offset++] = a[0]
      target.arr[offset++] = a[1]
      target.arr[offset++] = a[2]
      target.arr[offset++] = b[0]
      target.arr[offset++] = b[1]
      target.arr[offset++] = b[2]
    }
    const attr = target.geo.getAttribute('position') as THREE.BufferAttribute
    attr.needsUpdate = true
  }

  return {
    update(frame: SceneFrame) {
      const glow = Number(frame.params.glow ?? 1.1)
      const hue = Number(frame.params.hueShift ?? 0.55)
      const scale = Number(frame.params.scale ?? 1.0)
      const audioPulse = Number(frame.params.audioPulse ?? 0.6)
      const orbitSpeed = Number(frame.params.orbitSpeed ?? 0.08)

      orbitPhase += frame.dt * orbitSpeed
      camera.position.x = Math.sin(orbitPhase) * 0.65
      camera.lookAt(0, 0, 0)

      const pulse = 1 + frame.audio.volume * audioPulse * 0.35
      backdropRing.scale.setScalar(pulse * scale)
      tmpColor.setHSL(hue % 1, 0.85, Math.min(0.8, 0.35 + glow * 0.18))
      headMat.color.copy(tmpColor)
      ringMat.color.copy(tmpColor)

      const lm = frame.motion?.active ? frame.motion.landmarks : null

      if (lm?.headCenter) {
        const [hx, hy, hz] = toWorld(lm.headCenter, scale)
        headRing.position.set(hx, hy, hz)
        headRing.scale.setScalar(pulse)
      } else {
        // Graceful ambient silhouette when camera is off
        headRing.position.set(0, 0.65 + Math.sin(frame.time * 1.4) * 0.05, 0)
        headRing.scale.setScalar(pulse)
      }

      if (lm?.shoulders) {
        const [ax, ay, az] = toWorld(lm.shoulders[0], scale)
        const [bx, by, bz] = toWorld(lm.shoulders[1], scale)
        shoulderPositions[0] = ax
        shoulderPositions[1] = ay
        shoulderPositions[2] = az
        shoulderPositions[3] = bx
        shoulderPositions[4] = by
        shoulderPositions[5] = bz
        shoulderLine.visible = true
        ;(shoulderGeo.getAttribute('position') as THREE.BufferAttribute).needsUpdate = true
      } else {
        shoulderPositions[0] = -0.85 * scale
        shoulderPositions[1] = 0.05 * scale
        shoulderPositions[2] = 0
        shoulderPositions[3] = 0.85 * scale
        shoulderPositions[4] = 0.05 * scale
        shoulderPositions[5] = 0
        shoulderLine.visible = true
        ;(shoulderGeo.getAttribute('position') as THREE.BufferAttribute).needsUpdate = true
      }

      writeHand(fretHand, lm?.frettingHand ?? null, scale)
      writeHand(pickHand, lm?.pickingHand ?? null, scale)

      if (lm?.frettingHand?.[0] && lm?.pickingHand?.[0]) {
        const [ax, ay, az] = toWorld(lm.frettingHand[0], scale)
        const [bx, by, bz] = toWorld(lm.pickingHand[0], scale)
        neckPositions[0] = ax
        neckPositions[1] = ay
        neckPositions[2] = az
        neckPositions[3] = bx
        neckPositions[4] = by
        neckPositions[5] = bz
        neckLine.visible = true
        ;(neckGeo.getAttribute('position') as THREE.BufferAttribute).needsUpdate = true
      } else {
        neckLine.visible = false
      }

      renderer.render(scene, camera)
    },
    resize(w: number, h: number) {
      camera.aspect = Math.max(1, w) / Math.max(1, h)
      camera.updateProjectionMatrix()
    },
    action(key: string) {
      if (key === 'resetView') {
        orbitPhase = 0
      }
    },
    dispose() {
      headGeo.dispose()
      headMat.dispose()
      shoulderGeo.dispose()
      shoulderMat.dispose()
      neckGeo.dispose()
      neckMat.dispose()
      fretHand.geo.dispose()
      fretHand.mat.dispose()
      pickHand.geo.dispose()
      pickHand.mat.dispose()
      ringGeo.dispose()
      ringMat.dispose()
    },
  }
}
