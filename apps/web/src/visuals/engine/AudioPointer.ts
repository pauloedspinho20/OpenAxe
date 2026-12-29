/**
 * Plays the mouse from the guitar: turns volume and pick attacks into the same
 * pointer events a click and drag would send, so a scene reacts to playing in
 * every way it reacts to the mouse without any code of its own.
 *
 * - `turn`: each attack flicks the object and held notes keep pulling it; when
 *   the sound stops the pointer lets go and the scene's own inertia takes over.
 * - `sway`: the drag wanders around where it started and comes back to it, for
 *   scenes where dragging moves the camera or the picture.
 * - `stir`: the pointer roams the canvas, faster on attacks, then leaves.
 *
 * A real pointer always wins: this one lets go the moment it is used.
 */
import { newAttack } from '../audio/attack'
import type { AudioFeatures } from '../audio/features'
import type { AudioGesture, ScenePointerEvent } from '../types'

export type AudioPointerTrigger = 'off' | 'volume' | 'attack' | 'both'

export interface AudioPointerSettings {
  readonly trigger: AudioPointerTrigger
  /** How far and fast the gestures go, 0..2. */
  readonly strength: number
}

export const DEFAULT_AUDIO_POINTER: AudioPointerSettings = { trigger: 'both', strength: 1 }

/** No browser hands out a negative pointer id; -1 is "none" in several scenes. */
export const AUDIO_POINTER_ID = -7

/** Below this the guitar counts as silent. */
const SILENCE = 0.03
/** Seconds the real pointer keeps control after it was last used. */
const HAND_OVER = 0.8
/** Seconds of silence after which the next flick may turn the other way. */
const PHRASE_GAP = 1.2
/** The part of the canvas `stir` keeps to, from each edge. */
const MARGIN = 0.14

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v))

export interface CanvasSize {
  /** CSS pixels, like the events. */
  readonly width: number
  readonly height: number
}

export class AudioPointer {
  private settings: AudioPointerSettings = { trigger: 'off', strength: 1 }
  private readonly emit: (e: ScenePointerEvent) => void

  private pressed = false
  private roaming = false
  private x = 0
  private y = 0

  private readonly realDown = new Set<number>()
  private realInside = false
  private realX = 0
  private realY = 0
  private yielding = 0

  private prevOnset = 0
  private impulse = 0
  private env = 0
  private phase = 0
  private quiet = PHRASE_GAP
  private directionX = 1
  private directionY = 1
  private heading = 0.6

  constructor(emit: (e: ScenePointerEvent) => void) {
    this.emit = emit
  }

  setSettings(settings: AudioPointerSettings) {
    this.settings = settings
  }

  /** Forget the current gesture, for a new scene that never saw it begin. */
  reset() {
    this.pressed = false
    this.roaming = false
    this.impulse = 0
    this.env = 0
  }

  /** Call with every real pointer event, before the scene gets it. */
  real(e: ScenePointerEvent, gesture: AudioGesture | undefined) {
    if (e.type === 'down') this.realDown.add(e.id)
    else if (e.type !== 'move') this.realDown.delete(e.id)
    this.realInside = e.type !== 'leave'
    this.realX = e.x
    this.realY = e.y
    // Scenes that turn or sway ignore a mouse that only passes over.
    if (gesture !== 'stir' && this.realDown.size === 0 && e.type !== 'up') return
    this.yielding = HAND_OVER
    this.roaming = false
    if (this.pressed) this.send('up')
  }

  update(
    dt: number,
    audio: Readonly<AudioFeatures>,
    gesture: AudioGesture | undefined,
    size: CanvasSize,
    paused = false,
  ) {
    const attack = newAttack(audio.onset, this.prevOnset)
    this.prevOnset = audio.onset
    if (!gesture || dt <= 0) return
    if (this.realDown.size > 0) return
    if (this.yielding > 0) {
      this.yielding -= dt
      return
    }

    const { trigger, strength } = this.settings
    const live = !paused && trigger !== 'off' && strength > 0
    const level = live && trigger !== 'attack' ? audio.volume : 0
    const hit = live && trigger !== 'volume' ? attack : 0

    this.impulse *= Math.exp(-dt / 0.18)
    if (hit > 0) {
      if (this.quiet >= PHRASE_GAP) this.directionX = -this.directionX
      this.directionY = -this.directionY
      this.impulse = Math.max(this.impulse, hit)
    }
    const playing = level > SILENCE || this.impulse > SILENCE
    this.quiet = playing ? 0 : this.quiet + dt

    if (gesture === 'turn') this.turn(dt, level, playing, strength, size)
    else if (gesture === 'sway') this.sway(dt, level, strength, size)
    else this.stir(dt, level, playing, strength, size)
  }

  private send(type: ScenePointerEvent['type']) {
    this.pressed = type === 'down' || (type === 'move' && this.pressed)
    this.emit({ type, id: AUDIO_POINTER_ID, x: this.x, y: this.y })
  }

  private press(size: CanvasSize) {
    this.x = size.width / 2
    this.y = size.height / 2
    this.send('down')
  }

  private turn(dt: number, level: number, playing: boolean, strength: number, size: CanvasSize) {
    if (!playing) {
      if (this.pressed) this.send('up')
      return
    }
    if (!this.pressed) this.press(size)
    // Canvas heights per second.
    const speed = (0.12 * level + 0.95 * this.impulse) * strength * size.height
    this.x += this.directionX * speed * dt
    this.y += this.directionY * 0.35 * speed * dt
    this.send('move')
  }

  private sway(dt: number, level: number, strength: number, size: CanvasSize) {
    const goal = Math.min(1, level * 0.7 + this.impulse * 0.8)
    const tau = goal > this.env ? 0.12 : 0.7
    this.env += (goal - this.env) * (1 - Math.exp(-dt / tau))
    this.phase += dt * (0.5 + 1.1 * level + 1.6 * this.impulse)
    if (!this.pressed) {
      if (this.env < SILENCE) return
      this.press(size)
    }
    // Where the drag has got to, measured from where it began.
    const reach = this.env * strength * size.height
    const targetX = size.width / 2 + Math.sin(this.phase) * 0.16 * reach
    const targetY = size.height / 2 + Math.sin(this.phase * 0.73 + 0.6) * 0.07 * reach
    const follow = 1 - Math.exp(-dt / 0.1)
    this.x += (targetX - this.x) * follow
    this.y += (targetY - this.y) * follow
    if (this.env < 0.004) {
      // Land exactly on the start, so nothing drifts from phrase to phrase.
      this.x = size.width / 2
      this.y = size.height / 2
      this.send('move')
      this.send('up')
    } else this.send('move')
  }

  private stir(dt: number, level: number, playing: boolean, strength: number, size: CanvasSize) {
    if (!playing) {
      // Let a held note's last stroke finish before leaving.
      if (!this.roaming || this.quiet < 0.4) return
      this.roaming = false
      if (this.realInside) {
        this.x = this.realX
        this.y = this.realY
        this.send('move')
      } else this.send('leave')
      return
    }
    const { width, height } = size
    if (!this.roaming) {
      this.roaming = true
      if (this.realInside) {
        this.x = this.realX
        this.y = this.realY
      } else if (this.x <= 0 || this.y <= 0 || this.x >= width || this.y >= height) {
        this.x = width / 2
        this.y = height / 2
      }
    }
    this.phase += dt
    this.heading += (Math.sin(this.phase * 1.3) + Math.sin(this.phase * 0.7 + 2)) * 1.6 * dt
    const speed = (0.08 + 0.45 * level + 0.9 * this.impulse) * strength * height
    let dx = Math.cos(this.heading) * speed * dt
    let dy = Math.sin(this.heading) * speed * dt
    const nx = this.x + dx
    const ny = this.y + dy
    if ((nx < width * MARGIN && dx < 0) || (nx > width * (1 - MARGIN) && dx > 0)) dx = -dx
    if ((ny < height * MARGIN && dy < 0) || (ny > height * (1 - MARGIN) && dy > 0)) dy = -dy
    this.heading = Math.atan2(dy, dx)
    this.x = clamp(this.x + dx, 0, width)
    this.y = clamp(this.y + dy, 0, height)
    this.send('move')
  }
}
