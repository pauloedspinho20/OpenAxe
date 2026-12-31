/**
 * Moves a view by dragging: `x` and `y` follow the pointer in canvas heights
 * (right and up are positive), glide a little after a quick release and stay
 * where they were left. Dragging back to the start returns exactly there,
 * which the audio "sway" gesture relies on.
 */
import type { ScenePointerEvent } from '../types'

export interface DragOffsetOptions {
  /** Offset per canvas height dragged. */
  readonly sensitivity?: number
  /** Furthest `x` and `y` can go from the middle. */
  readonly limitX?: number
  readonly limitY?: number
}

/** How fast the view follows the pointer, 1/s. */
const FOLLOW = 18
/** Seconds of the release speed the view still travels. */
const GLIDE = 0.22

const clamp = (v: number, limit: number) => Math.min(limit, Math.max(-limit, v))

export class DragOffset {
  x = 0
  y = 0

  private readonly canvas: HTMLCanvasElement
  private id: number | null = null
  private released = false
  private lastX = 0
  private lastY = 0
  /** Dragged since the last frame. */
  private dx = 0
  private dy = 0
  /** Dragged since the press, so a reset mid-drag can still end at the middle. */
  private heldX = 0
  private heldY = 0
  private toX = 0
  private toY = 0
  private speedX = 0
  private speedY = 0

  constructor(canvas: HTMLCanvasElement) {
    this.canvas = canvas
  }

  pointer(e: ScenePointerEvent) {
    if (e.type === 'down') {
      if (this.id !== null) return
      this.id = e.id
      this.heldX = this.heldY = this.speedX = this.speedY = 0
    } else if (e.id !== this.id) return
    else if (e.type === 'move') {
      const height = Math.max(this.canvas.clientHeight, 1)
      this.dx += (e.x - this.lastX) / height
      this.dy -= (e.y - this.lastY) / height
    } else {
      this.id = null
      this.released = true
    }
    this.lastX = e.x
    this.lastY = e.y
  }

  /** Eases back to the middle. */
  reset() {
    this.toX = this.heldX
    this.toY = this.heldY
    this.speedX = this.speedY = 0
  }

  update(dt: number, options: DragOffsetOptions = {}) {
    if (dt <= 0) return
    const { sensitivity = 1, limitX = Infinity, limitY = Infinity } = options
    const dx = this.dx * sensitivity
    const dy = this.dy * sensitivity
    this.dx = this.dy = 0
    this.toX += dx
    this.toY += dy
    this.heldX += dx
    this.heldY += dy
    if (this.released) {
      this.released = false
      this.toX += this.speedX * GLIDE
      this.toY += this.speedY * GLIDE
      this.heldX = this.heldY = this.speedX = this.speedY = 0
    } else if (this.id !== null) {
      const k = 1 - Math.exp(-dt / 0.05)
      this.speedX += (dx / dt - this.speedX) * k
      this.speedY += (dy / dt - this.speedY) * k
    }
    this.toX = clamp(this.toX, limitX)
    this.toY = clamp(this.toY, limitY)
    const follow = 1 - Math.exp(-dt * FOLLOW)
    this.x += (this.toX - this.x) * follow
    this.y += (this.toY - this.y) * follow
  }
}
