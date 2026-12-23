/**
 * Turns an object by dragging, with inertia after release. Feed it the host's
 * pointer events and read `quat` (world space) each frame.
 */
import { Quaternion, Vector3 } from 'three'

import type { ScenePointerEvent } from '../types'

export interface DragSpinOptions {
  /** Radians per CSS pixel. */
  readonly sensitivity: number
  /** How fast the spin fades after release, 1/s. */
  readonly damping: number
}

/** How fast the spin follows the pointer, 1/s. */
const RESPONSE = 16
const MAX_RATE = 12
/** How fast `reset()` eases back to the resting pose, 1/s. */
const RESET_RATE = 4

const clamp = (v: number, limit: number) => Math.max(-limit, Math.min(limit, v))

export class DragSpin {
  readonly quat = new Quaternion()
  /** Screen axes in world space. */
  readonly up = new Vector3(0, 1, 0)
  readonly right = new Vector3(1, 0, 0)

  private readonly step = new Quaternion()
  private readonly rest = new Quaternion()
  private id: number | null = null
  private x = 0
  private y = 0
  private dx = 0
  private dy = 0
  private yaw = 0
  private pitch = 0
  private resetting = false

  pointer(e: ScenePointerEvent) {
    if (e.type === 'down' && this.id === null) {
      this.id = e.id
      this.x = e.x
      this.y = e.y
      this.resetting = false
    } else if (e.id !== this.id) {
      return
    } else if (e.type === 'move') {
      this.dx += e.x - this.x
      this.dy += e.y - this.y
      this.x = e.x
      this.y = e.y
    } else if (e.type === 'up') {
      this.id = null
    }
  }

  /** Lets go without gliding, e.g. when a second finger starts a pinch. */
  cancel() {
    this.id = null
    this.dx = this.dy = this.yaw = this.pitch = 0
  }

  reset() {
    this.cancel()
    this.resetting = true
  }

  update(dt: number, { sensitivity, damping }: DragSpinOptions) {
    if (dt <= 0) return
    if (this.id !== null) {
      const follow = 1 - Math.exp(-dt * RESPONSE)
      this.yaw += ((this.dx * sensitivity) / dt - this.yaw) * follow
      this.pitch += ((this.dy * sensitivity) / dt - this.pitch) * follow
    } else {
      const decay = Math.exp(-dt * damping)
      this.yaw *= decay
      this.pitch *= decay
    }
    this.dx = this.dy = 0
    this.yaw = clamp(this.yaw, MAX_RATE)
    this.pitch = clamp(this.pitch, MAX_RATE)
    this.quat.premultiply(this.step.setFromAxisAngle(this.up, this.yaw * dt))
    this.quat.premultiply(this.step.setFromAxisAngle(this.right, this.pitch * dt)).normalize()
    if (this.resetting) {
      this.quat.slerp(this.rest, 1 - Math.exp(-dt * RESET_RATE))
      if (this.quat.angleTo(this.rest) < 0.001) this.resetting = false
    }
  }
}
