/**
 * How the fish moves: where it heads, how it turns and bends, when it blinks.
 * World space, no rendering. The body curves into a turn and the fins follow
 * through a critically damped spring.
 */
import { MathUtils, Matrix4, Quaternion, Vector2, Vector3, type PerspectiveCamera } from 'three'

import type { ParamReader } from '../../sceneParams'

const { clamp, lerp, randFloat, randFloatSpread, smoothstep } = MathUtils

const Z_NEAR = 1
const Z_FAR = -2.2
const UP = new Vector3(0, 1, 0)

/** Smoothed 0..1 step. */
const ease = (x: number) => smoothstep(x, 0, 1)

/** An open-hold-close envelope that repeats now and then. */
export class Pulse {
  /** Seconds in; null while resting. Negative is the gap before a repeat. */
  private t: number | null = null
  private next: number
  private repeat = false
  private readonly shape: {
    readonly rise: number
    readonly hold: number
    readonly fall: number
    readonly repeatChance: number
    readonly gap: number
  }

  constructor(shape: Pulse['shape'], firstIn: number) {
    this.shape = shape
    this.next = firstIn
  }

  trigger() {
    this.t = 0
    this.repeat = Math.random() < this.shape.repeatChance
  }

  /** Advances and returns 0..1. `interval` is the average rest, seconds. */
  step(dt: number, interval: number): number {
    const { rise, hold, fall, gap } = this.shape
    if (this.t === null) {
      this.next -= dt
      if (this.next > 0) return 0
      this.trigger()
      this.next = interval * (0.5 + Math.random())
    }
    this.t = (this.t ?? 0) + dt
    if (this.t > rise + hold + fall) {
      this.t = this.repeat ? -gap : null
      this.repeat = false
    }
    if (this.t === null || this.t < 0) return 0
    if (this.t < rise) return ease(this.t / rise)
    if (this.t < rise + hold) return 1
    return 1 - ease((this.t - rise - hold) / fall)
  }
}

/** Critically damped spring towards a moving target. */
class Spring {
  value = 0
  private velocity = 0

  step(target: number, dt: number, w = 3.2) {
    this.velocity += (w * w * (target - this.value) - 2 * w * this.velocity) * dt
    this.value += this.velocity * dt
  }
}

export class Swimmer {
  readonly position = new Vector3(-1.2, -0.1, -0.4)
  readonly heading = new Quaternion()
  /** Body curvature, and the fins' lagging copy. */
  turn = 0
  pitch = 0
  readonly finTurn = new Spring()
  readonly finPitch = new Spring()
  yawRate = 0
  /** Speed relative to the swim speed setting. */
  effort = 0.8

  private readonly camera: PerspectiveCamera
  private readonly p: ParamReader
  private readonly desired = new Vector3(1, 0, 0)
  private readonly target = new Vector3()
  private speed: number
  private speedFactor = 1
  private timer = 0
  private segment = 8
  private pitchRate = 0
  private turnSpeed = 0

  private following = false
  private readonly cursor = new Vector3()
  private orbitAngle = Math.random() * Math.PI * 2
  private readonly orbitOffset = new Vector3()
  private orbitTimer = 0
  private orbitHold = 3

  private readonly a = new Vector3()
  private readonly b = new Vector3()
  private readonly c = new Vector3()
  private readonly q = new Quaternion()
  private readonly last = new Quaternion()
  private readonly m = new Matrix4()

  constructor(camera: PerspectiveCamera, p: ParamReader) {
    this.camera = camera
    this.p = p
    this.speed = p.num('swimSpeed') * 0.8
    this.look(this.desired, this.heading)
    this.pickTarget()
  }

  newDirection() {
    if (this.following) this.pickOrbit()
    else this.pickTarget()
  }

  /** Orientation facing `dir` with the back up. */
  private look(dir: Vector3, out: Quaternion) {
    const x = this.a.copy(dir).normalize()
    const z = this.b.crossVectors(x, UP)
    if (z.lengthSq() < 1e-6) z.set(0, 0, 1)
    z.normalize()
    const y = this.c.crossVectors(z, x)
    return out.setFromRotationMatrix(this.m.makeBasis(x, y, z))
  }

  /** Half the visible height at depth z. */
  private halfHeight(z: number) {
    return (this.camera.position.z - z) * Math.tan(MathUtils.degToRad(this.camera.fov) * 0.5)
  }

  /** Half extents the fish's centre may use at depth z, keeping its fins in frame. */
  private bounds(z: number) {
    const scale = this.p.num('fishScale')
    const roam = this.p.num('roamArea')
    const h = this.halfHeight(z)
    return {
      x: Math.max(h * this.camera.aspect - 1.35 * scale, 0.2) * roam,
      y: Math.max(h - 0.95 * scale, 0.15) * roam,
    }
  }

  private inside(v: Vector3, slack: number) {
    const roam = this.p.num('roamArea')
    if (v.z > Z_NEAR * roam + slack || v.z < Z_FAR * roam - slack) return false
    const b = this.bounds(v.z)
    return Math.abs(v.x) <= b.x + slack && Math.abs(v.y) <= b.y + slack
  }

  private pickTarget() {
    const roam = this.p.num('roamArea')
    const ahead = new Vector3(1, 0, 0).applyQuaternion(this.heading)
    const candidate = new Vector3()
    let best = -Infinity
    for (let i = 0; i < 12; i++) {
      const z = lerp(Z_FAR, Z_NEAR, Math.random()) * roam
      const b = this.bounds(z)
      candidate.set(randFloatSpread(2 * b.x), randFloatSpread(2 * b.y), z)
      const d = candidate.distanceTo(this.position)
      const dir = this.a.subVectors(candidate, this.position).normalize()
      // Prefer far points and big turns.
      const score =
        Math.min(d, 4) + (1 - dir.dot(ahead)) * 1.2 + Math.random() * 0.6 - (d < 1.5 ? 10 : 0)
      if (score > best) {
        best = score
        this.target.copy(candidate)
      }
    }
    this.speedFactor = Math.random() < 0.25 ? randFloat(0.35, 0.5) : randFloat(0.85, 1.2)
    this.segment = randFloat(6, 11)
    this.timer = 0
  }

  /** Next point on a loose ring round the pointer, roughly opposite, so the fish passes it. */
  private pickOrbit() {
    this.orbitAngle += Math.PI * randFloat(0.65, 1.35) * (Math.random() < 0.5 ? -1 : 1)
    const r = this.p.num('followRadius') * randFloat(0.7, 1.2)
    this.orbitOffset.set(
      Math.cos(this.orbitAngle) * r,
      Math.sin(this.orbitAngle) * r * 0.6,
      randFloat(-1, 0.2),
    )
    this.orbitHold = randFloat(2, 3.5)
    this.orbitTimer = 0
  }

  /** Where the pointer's ray meets the plane z = 0. */
  private pointerWorld(ndc: Vector2, out: Vector3) {
    const eye = this.camera.position
    const ray = this.a.set(ndc.x, ndc.y, 0.5).unproject(this.camera).sub(eye).normalize()
    return out.copy(eye).addScaledVector(ray, -eye.z / Math.min(ray.z, -1e-4))
  }

  /** `pointer` in -1..1, or null when it is away or not followed. */
  step(dt: number, pointer: Vector2 | null) {
    const { p, position, target, heading } = this
    const strength = p.num('followStrength')
    const following = pointer !== null
    if (following !== this.following) {
      this.following = following
      if (pointer) {
        this.pointerWorld(pointer, this.cursor)
        this.pickOrbit()
      } else this.pickTarget()
    }

    if (pointer) {
      const raw = this.pointerWorld(pointer, this.b)
      this.cursor.lerp(raw, 1 - Math.exp(-dt * (3 + 3 * strength)))
      this.orbitTimer += dt
      const goal = this.a.copy(this.cursor).add(this.orbitOffset)
      if (this.orbitTimer > this.orbitHold || position.distanceTo(goal) < 0.5) this.pickOrbit()
      target.copy(this.cursor).add(this.orbitOffset)
      // Near the pointer the fish may come closer to the edges.
      const scale = p.num('fishScale')
      target.z = clamp(target.z, Z_FAR, 0.3)
      const h = this.halfHeight(target.z)
      const bx = Math.max(h * this.camera.aspect - 0.9 * scale, 0.2)
      const by = Math.max(h - 0.65 * scale, 0.15)
      target.x = clamp(target.x, -bx, bx)
      target.y = clamp(target.y, -by, by)
      // Hurry when the pointer is far, drift when it is close.
      const far = 0.6 + 0.45 * strength * position.distanceTo(this.cursor)
      this.speedFactor = clamp(far, 0.6, 1 + 1.2 * strength)
    } else {
      this.timer += dt
      const lost = this.timer > 1.5 && !this.inside(position, 0.6) && !this.inside(target, 0)
      if (lost || position.distanceTo(target) < 0.9 || this.timer > this.segment) this.pickTarget()
    }
    const eager = following ? strength : 0

    // Desired direction, with limited pitch so the fish stays upright.
    const dir = this.a.subVectors(target, position)
    if (dir.lengthSq() < 1e-8) dir.copy(this.desired)
    dir.normalize()
    dir.y = clamp(dir.y, -0.5, 0.5)
    dir.normalize()
    this.turnToward(dir, 1 - Math.exp(-dt * 1.6 * (1 + eager)))

    // The turn speed eases in and out, so the yaw rate and the fins never jump.
    this.look(this.desired, this.q)
    this.last.copy(heading)
    const angle = heading.angleTo(this.q)
    const maxTurn = p.num('turnRate') * (1 + 0.8 * eager)
    const wantTurn = maxTurn * smoothstep(angle, 0, 0.7)
    this.turnSpeed += (wantTurn - this.turnSpeed) * (1 - Math.exp(-dt * 2.5))
    heading.rotateTowards(this.q, Math.min(angle, this.turnSpeed * dt))

    // Local angular velocity.
    const delta = this.last.invert().multiply(heading)
    const sign = (delta.w < 0 ? -2 : 2) / Math.max(dt, 1e-4)
    const k = 1 - Math.exp(-dt * 5)
    this.yawRate += (delta.y * sign - this.yawRate) * k
    this.pitchRate += (delta.z * sign - this.pitchRate) * k

    const swim = p.num('swimSpeed')
    const slow = 1 - 0.35 * Math.min(Math.abs(this.yawRate) / Math.max(maxTurn, 0.01), 1)
    const wantSpeed = swim * this.speedFactor * slow
    this.speed += (wantSpeed - this.speed) * (1 - Math.exp(-dt * 0.9 * (1 + eager)))
    position.addScaledVector(this.a.set(1, 0, 0).applyQuaternion(heading), this.speed * dt)
    this.effort = this.speed / Math.max(swim, 0.05)

    // Curvature from the turn, then the fins after it.
    const bend = (p.num('fishScale') * p.num('turnBend')) / Math.max(this.speed, 0.2)
    const follow = 1 - Math.exp(-dt * 3)
    this.turn += (clamp(-this.yawRate * bend * 0.5, -1.8, 1.8) - this.turn) * follow
    this.pitch += (clamp(this.pitchRate * bend * 0.25, -0.8, 0.8) - this.pitch) * follow
    this.finTurn.step(this.turn, dt)
    this.finPitch.step(this.pitch, dt)
  }

  /**
   * Rotates the desired direction part of the way to `dir`. Going round by angle
   * never passes through a zero vector, so a target right behind can't flip it.
   */
  private turnToward(dir: Vector3, fraction: number) {
    const angle = this.desired.angleTo(dir)
    if (angle < 1e-5) {
      this.desired.copy(dir)
      return
    }
    const axis = this.b.crossVectors(this.desired, dir)
    if (axis.lengthSq() < 1e-8) axis.copy(UP)
    this.desired.applyAxisAngle(axis.normalize(), angle * fraction)
  }
}
