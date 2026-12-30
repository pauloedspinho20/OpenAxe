/**
 * How the Fluid Figure moves (see ./definition.ts for credit): a dance and a
 * calm pose blended together, and the springs that make the fluid lag behind.
 * No rendering here; ./scene.ts copies the results into uniforms.
 */
import * as THREE from 'three'

import { newAttack } from '../../audio/attack'
import type { ParamReader } from '../../sceneParams'
import { createCells, seededRandom } from './figure'

const { clamp, degToRad, smootherstep } = THREE.MathUtils
const DEG = Math.PI / 180

const AXIS_X = new THREE.Vector3(1, 0, 0)
const AXIS_Y = new THREE.Vector3(0, 1, 0)
const AXIS_Z = new THREE.Vector3(0, 0, 1)
const BODY_PIVOT = new THREE.Vector3(0, -1.5, 0)
const EYE_LEVEL = 0.4
/** The pointer's plane floats this far in front of the face. */
const POINTER_REACH = 1.05

/** Seconds between the calm and dancing poses. */
const FADE_TO_CALM = 1.4
const FADE_TO_DANCE = 0.5
/** Picks closer together than this share a beat, so fast runs don't shake the head. */
const MIN_BEAT_GAP = 0.28
/** How quickly the head reaches the side a pick sent it to. */
const BEAT_SPRING = 13
/** The guitar counts as playing above this `activity`. */
const PLAYING = 0.25
/** Longer frames would kick the springs, so they restart instead. */
const MAX_DT = 0.05
const SPRING_RATE = 120

/** Angles in radians. `lean` and `turn` belong to the torso, the rest to the head. */
const createPose = () => ({
  roll: 0,
  yaw: 0,
  pitch: 0,
  shiftX: 0,
  shiftY: 0,
  lean: 0,
  turn: 0,
  bodyX: 0,
  bodyY: 0,
  breath: 0,
})
type Pose = ReturnType<typeof createPose>
const POSE_KEYS = Object.keys(createPose()) as (keyof Pose)[]

interface MotionInput {
  /** Real seconds; the tempo and the springs run on it. */
  readonly dt: number
  readonly onset: number
  readonly activity: number
  /** Half the height of the view at the figure, its aspect and the camera's height. */
  readonly halfHeight: number
  readonly aspect: number
  readonly cameraY: number
}

/** -1..1, reaching a side exactly on the beat. Snap moves faster and holds longer. */
export function swing(phase: number, snap: number): number {
  const c = Math.cos(Math.PI * phase)
  return snap < 0.01 ? c : Math.tanh(snap * 1.6 * c) / Math.tanh(snap * 1.6)
}

export class FigureMotion {
  readonly neckRotation = new THREE.Vector3()
  readonly neckShift = new THREE.Vector3()
  readonly bodyRotation = new THREE.Matrix3()
  readonly bodyInverse = new THREE.Matrix4()

  beat = 0
  /** 0 dancing, 1 calm. */
  calm = 1
  /** 0..1, how hard the current beat hits. */
  accent = 0.4

  private readonly p: ParamReader
  private readonly cells = createCells()
  private time = 0
  private fluid = 0

  private blend = 1
  private style = ''
  private nudge = 0
  private beatTarget = 0
  private beatVelocity = 0
  private sinceBeat = Infinity
  private lastOnset = 0
  private hit = 0

  private readonly dancePose = createPose()
  private readonly calmPose = createPose()
  private readonly pose = createPose()

  private readonly random = seededRandom(31)
  private readonly look = {
    yaw: 0,
    pitch: 0,
    yawRate: 0,
    pitchRate: 0,
    following: false,
    aimYaw: 0,
    aimPitch: 0,
    fromYaw: 0,
    fromPitch: 0,
    toYaw: 0,
    toPitch: 0,
    progress: 1,
    duration: 1,
    wait: 1.5,
    side: -1,
    away: false,
    torso: 0,
  }
  /** -1..1 with y up; `idle` = seconds since it last moved. */
  private readonly pointer = { x: 0, y: 0, idle: Infinity }

  private readonly head = { x: 0, y: 0, yaw: 0 }
  private readonly slosh = {
    x: 0,
    y: 0,
    vx: 0,
    vy: 0,
    lastX: 0,
    lastY: 0,
    lastVx: 0,
    lastVy: 0,
    ready: false,
  }
  /** Rotation of the fluid around the neck when the head turns aside. */
  private readonly swirl = { angle: 0, velocity: 0, lastYaw: 0 }

  private readonly neckQuat = new THREE.Quaternion()
  private readonly bodyQuat = new THREE.Quaternion()
  private readonly stepQuat = new THREE.Quaternion()
  private readonly matrix = new THREE.Matrix4()
  private readonly position = new THREE.Vector3()
  private readonly scale = new THREE.Vector3(1, 1, 1)
  private readonly pivot = new THREE.Vector3()

  constructor(p: ParamReader) {
    this.p = p
  }

  /** `timeScale` slows the calm movement and the fluid, not the beat. */
  update(input: MotionInput, timeScale: number) {
    const dt = Math.min(input.dt, MAX_DT)
    const t = dt * timeScale
    this.time += t
    this.advanceBeat(input, dt)
    this.fluid += t * this.p.num('fluidMotion') * (1 - 0.45 * this.calm)
    this.updateDance()
    this.updateCalm(input, dt, t)
    this.applyPose()
    if (input.dt > MAX_DT) this.slosh.ready = false
    this.updateFluid(dt)
  }

  // ——— Input ———

  movePointer(x: number, y: number) {
    this.pointer.x = x
    this.pointer.y = y
    this.pointer.idle = 0
  }

  leavePointer() {
    const { pointer } = this
    const delay = this.p.num('idleDelay')
    if (pointer.idle < delay) pointer.idle = Math.max(pointer.idle, delay - 0.6)
  }

  /** The nearest beat glides to this moment. */
  syncBeat() {
    this.nudge = Math.round(this.beat) - this.beat
  }

  lookNow() {
    this.pointer.idle = Infinity
    this.look.following = false
    this.chooseLook()
  }

  // ——— Dance ———

  private advanceBeat({ dt: realDt, onset, activity }: MotionInput, dt: number) {
    const style = this.p.str('style')
    if (style !== this.style) {
      this.style = style
      this.nudge = 0
      this.beatTarget = Math.round(this.beat)
      this.beatVelocity = 0
    }
    const attack = newAttack(onset, this.lastOnset)
    this.lastOnset = onset
    this.sinceBeat += dt

    let dancing = style === 'tempo'
    if (style === 'playing') {
      dancing = activity > PLAYING
      if (attack > 0 && this.sinceBeat >= MIN_BEAT_GAP) {
        this.beatTarget++
        this.sinceBeat = 0
      }
      // Critically damped, so it lands on the beat without swinging past.
      const offset = this.beat - this.beatTarget
      const pull = this.beatVelocity + BEAT_SPRING * offset
      const decay = Math.exp(-BEAT_SPRING * dt)
      this.beat = this.beatTarget + (offset + pull * dt) * decay
      this.beatVelocity = (this.beatVelocity - BEAT_SPRING * pull * dt) * decay
      // Rises over a few frames: a jump would jolt the neck.
      const goal = Math.max(attack, onset)
      this.hit += (goal - this.hit) * (1 - Math.exp(-dt / (goal > this.hit ? 0.03 : 0.12)))
    } else {
      // The real frame time keeps the tempo exact.
      this.beat += (realDt * this.p.num('bpm')) / 60
      const shift = this.nudge * (1 - Math.exp(-dt * 7))
      this.beat += shift
      this.nudge -= shift
      this.hit = (0.5 + 0.5 * Math.cos(2 * Math.PI * (this.beat - 0.04))) ** 2
    }
    this.blend = clamp(this.blend + (dancing ? -dt / FADE_TO_DANCE : dt / FADE_TO_CALM), 0, 1)
    this.calm = smootherstep(this.blend, 0, 1)
  }

  private updateDance() {
    const { p, beat, hit, dancePose: m } = this
    const phase = beat / (Number(p.str('beatsPerSwing')) || 1)
    const snap = p.num('snap')
    const main = swing(phase, snap)
    // Shoulders and turn follow the head.
    const late = swing(phase - 0.13, snap * 0.6)
    // Some swings are a little wider, so the loop does not look mechanical.
    const size = 1 + 0.1 * Math.sin((phase * Math.PI) / 8) + 0.05 * Math.sin((phase * Math.PI) / 3)
    const shoulders = p.num('shoulders')

    // Screen right is +x: a head falling to the right turns clockwise (negative z).
    m.roll = -main * size * p.num('headSway') * DEG
    m.yaw =
      (late * p.num('headTurn') + Math.sin((beat * Math.PI) / 8 - 0.6) * p.num('slowTurn')) * DEG
    m.pitch = (hit - 0.35) * p.num('nod') * DEG
    m.shiftX = main * size * p.num('sideShift')
    m.shiftY = (-hit * 0.012 * p.num('nod')) / 5
    // The torso leans against the head and drops on the beat.
    m.lean = late * shoulders * DEG
    m.turn = -late * shoulders * 1.2 * DEG
    m.bodyX = (late * 0.012 * shoulders) / 2.4
    m.bodyY = (-hit * 0.01 * shoulders) / 2.4
  }

  // ——— Calm: breathing, idle drift and a look aside from time to time ———

  private startLook(yaw: number, pitch: number, wait: number) {
    const { look } = this
    look.fromYaw = look.yaw
    look.fromPitch = look.pitch
    look.toYaw = yaw
    look.toPitch = pitch
    look.progress = 0
    // Wider turns take longer.
    look.duration = 0.8 + Math.abs(yaw - look.yaw) * 1.6
    look.wait = wait
  }

  private chooseLook() {
    const { look, random, p } = this
    if (look.away && random() < 0.8) {
      // Back to the viewer, almost centred.
      look.away = false
      const wait = p.num('lookInterval') * (0.65 + 0.7 * random())
      this.startLook((random() - 0.5) * 6 * DEG, (random() - 0.5) * 2 * DEG, wait)
      return
    }
    // After a look aside it may go straight to the other side.
    if (look.away) look.side = -look.side
    else look.side = random() < 0.5 ? -1 : 1
    look.away = true
    const yaw = look.side * p.num('lookAngle') * (0.7 + 0.3 * random()) * DEG
    this.startLook(yaw, (random() * 9 - 5) * DEG, 1.2 + 1.6 * random())
  }

  /** Two smoothing stages: a soft start, no overshoot, and any pointer jump is fine. */
  private followPointer({ halfHeight, aspect, cameraY }: MotionInput, dt: number) {
    const { look, pointer, p } = this
    const dx = pointer.x * halfHeight * aspect
    const dy = cameraY + pointer.y * halfHeight - EYE_LEVEL
    const limit = degToRad(p.num('followAngle'))
    const pitchLimit = Math.min(limit, 24 * DEG)
    const yaw = limit * Math.tanh(Math.atan2(dx, POINTER_REACH) / limit)
    const down = -0.7 * Math.atan2(dy, Math.hypot(dx, POINTER_REACH))
    const pitch = pitchLimit * Math.tanh(down / pitchLimit)
    const speed = p.num('followSpeed')
    const k = 1 - Math.exp(-dt * 9 * speed)
    look.aimYaw += (yaw - look.aimYaw) * k
    look.aimPitch += (pitch - look.aimPitch) * k
    const steps = Math.max(1, Math.ceil(dt * SPRING_RATE))
    const h = dt / steps
    const omega = 5.5 * speed
    for (let i = 0; i < steps; i++) {
      look.yawRate += (omega * omega * (look.aimYaw - look.yaw) - 2 * omega * look.yawRate) * h
      look.pitchRate +=
        (omega * omega * (look.aimPitch - look.pitch) - 2 * omega * look.pitchRate) * h
      look.yaw += look.yawRate * h
      look.pitch += look.pitchRate * h
    }
  }

  private updateCalm(input: MotionInput, dt: number, t: number) {
    const { look, pointer, p, time, calmPose: m } = this
    pointer.idle += dt
    let travel = 0
    if (p.bool('followCursor') && pointer.idle < p.num('idleDelay')) {
      if (!look.following) {
        look.following = true
        look.aimYaw = look.yaw
        look.aimPitch = look.pitch
      }
      this.followPointer(input, dt)
    } else {
      if (look.following) {
        // The pointer rests: look aside right away.
        look.following = false
        look.away = false
        this.chooseLook()
      }
      if (look.progress < 1) {
        look.progress = Math.min(1, look.progress + (t * p.num('lookSpeed')) / look.duration)
      } else {
        look.wait -= t
        if (look.wait <= 0) this.chooseLook()
      }
      // Minimum jerk curve: soft start, soft stop.
      const s = look.progress
      const ease = s * s * s * (10 + s * (6 * s - 15))
      const yaw = look.fromYaw + (look.toYaw - look.fromYaw) * ease
      const pitch = look.fromPitch + (look.toPitch - look.fromPitch) * ease
      if (dt > 0) {
        look.yawRate = (yaw - look.yaw) / dt
        look.pitchRate = (pitch - look.pitch) / dt
      }
      look.yaw = yaw
      look.pitch = pitch
      travel = Math.abs(look.toYaw - look.fromYaw) * Math.sin(Math.PI * ease)
    }
    // The shoulders follow a little, and later.
    look.torso += (look.yaw * 0.16 - look.torso) * (1 - Math.exp(-dt * 2.2))

    const phase = (time * 2 * Math.PI) / 4.4
    const breath = Math.sin(phase - 0.35 * Math.sin(phase)) * p.num('breathing')
    m.roll =
      -look.yaw * 0.11 + (0.9 * Math.sin(time * 0.53) + 0.5 * Math.sin(time * 0.91 + 1.3)) * DEG
    m.yaw = look.yaw + 1.4 * Math.sin(time * 0.37 + 0.8) * DEG
    m.pitch = look.pitch + travel * 0.07 - breath * 0.7 * DEG
    m.shiftX = Math.sin(look.yaw) * 0.018 + 0.004 * Math.sin(time * 0.53)
    m.shiftY = -breath * 0.003
    m.lean = 0.45 * Math.sin(time * 0.31) * DEG
    m.turn = look.torso
    m.bodyX = 0.006 * Math.sin(time * 0.31 + 0.4)
    m.bodyY = breath * 0.009
    m.breath = breath
  }

  // ——— Result ———

  private applyPose() {
    const { pose: m, dancePose, calmPose, calm, neckQuat, bodyQuat, stepQuat, position } = this
    for (const key of POSE_KEYS) {
      m[key] = dancePose[key] + (calmPose[key] - dancePose[key]) * calm
    }

    neckQuat.setFromAxisAngle(AXIS_Z, m.roll)
    neckQuat.multiply(stepQuat.setFromAxisAngle(AXIS_X, m.pitch))
    neckQuat.multiply(stepQuat.setFromAxisAngle(AXIS_Y, m.yaw))
    // As a scaled rotation vector, which the shader bends along the neck.
    const angle = 2 * Math.acos(clamp(neckQuat.w, -1, 1))
    const k = angle < 1e-4 ? 2 : angle / Math.sin(angle / 2)
    this.neckRotation.set(neckQuat.x * k, neckQuat.y * k, neckQuat.z * k)
    this.neckShift.set(m.shiftX, m.shiftY, 0)

    bodyQuat.setFromAxisAngle(AXIS_Z, m.lean)
    bodyQuat.multiply(stepQuat.setFromAxisAngle(AXIS_Y, m.turn))
    this.bodyRotation.setFromMatrix4(this.matrix.makeRotationFromQuaternion(bodyQuat))
    // The chest widens slightly with every breath.
    this.scale.set(1 + 0.006 * m.breath, 1, 1 + 0.02 * m.breath)
    this.pivot.copy(BODY_PIVOT).applyQuaternion(bodyQuat)
    position.copy(BODY_PIVOT).sub(this.pivot)
    position.x += m.bodyX
    position.y += m.bodyY
    this.bodyInverse.copy(this.matrix.compose(position, bodyQuat, this.scale)).invert()

    // No beat accents while calm.
    this.accent = this.hit + (0.4 - this.hit) * calm
    this.head.x = Math.sin(-m.roll) * 0.7 + m.shiftX
    this.head.y = Math.cos(m.roll) * 0.7 - 0.03 * this.hit * (1 - calm)
    this.head.yaw = (calmPose.yaw + calmPose.turn) * calm
  }

  /** The fluid lags behind the glass: a damped spring driven by the head's acceleration. */
  private updateFluid(dt: number) {
    const { slosh, swirl, head } = this
    if (dt <= 0) return
    if (!slosh.ready) {
      slosh.lastX = head.x
      slosh.lastY = head.y
      slosh.lastVx = 0
      slosh.lastVy = 0
      swirl.lastYaw = head.yaw
      swirl.angle = head.yaw
      swirl.velocity = 0
      slosh.ready = true
      return
    }
    const vx = (head.x - slosh.lastX) / dt
    const vy = (head.y - slosh.lastY) / dt
    const ax = clamp((vx - slosh.lastVx) / dt, -20, 20)
    const ay = clamp((vy - slosh.lastVy) / dt, -20, 20)
    slosh.lastX = head.x
    slosh.lastY = head.y
    slosh.lastVx = vx
    slosh.lastVy = vy
    const steps = Math.max(1, Math.ceil(dt * SPRING_RATE))
    const h = dt / steps
    const stiffness = 9.5 * 9.5
    const damping = 2 * 0.32 * 9.5
    for (let i = 0; i < steps; i++) {
      slosh.vx += (-stiffness * slosh.x - damping * slosh.vx - ax * 0.55) * h
      slosh.vy += (-stiffness * slosh.y - damping * slosh.vy - ay * 0.55) * h
      slosh.x += slosh.vx * h
      slosh.y += slosh.vy * h
    }
    const yawRate = (head.yaw - swirl.lastYaw) / dt
    const pull = 4.6 * 4.6
    const drag = 2.6
    for (let i = 1; i <= steps; i++) {
      const yaw = swirl.lastYaw + ((head.yaw - swirl.lastYaw) * i) / steps
      swirl.velocity += (pull * (yaw - swirl.angle) + drag * (yawRate - swirl.velocity)) * h
      swirl.angle += swirl.velocity * h
    }
    swirl.lastYaw = head.yaw
  }

  /** Writes each cell's centre and radius. */
  placeCells(out: readonly THREE.Vector4[]) {
    const { p, fluid: t, slosh, swirl } = this
    const amount = p.num('slosh')
    const sx = clamp(slosh.x, -0.16, 0.16) * amount
    const sy = clamp(slosh.y, -0.1, 0.1) * amount
    const lag = clamp(swirl.angle - swirl.lastYaw, -0.7, 0.7) * amount
    const size = p.num('cellSize') * (1 + (this.accent * 0.05 * p.num('beatPulse')) / 0.35)
    this.cells.forEach((c, i) => {
      const wave = 0.045 * c.move
      const reach = c.head ? c.move * clamp(0.25 + c.y, 0.1, 1) : 0.12
      const twist = c.head ? lag * clamp((c.y + 0.25) * 2.5, 0, 1) : 0
      const cos = Math.cos(twist)
      const sin = Math.sin(twist)
      const depth = c.z + 0.06
      const [rx, ry, rz, rr] = c.rate
      const [px, py, pz, pr] = c.phase
      out[i]!.set(
        c.x * cos + depth * sin + wave * Math.sin(t * rx * 1.7 + px) + sx * reach,
        c.y + wave * Math.sin(t * ry * 1.7 + py) + sy * reach - Math.abs(sx) * 0.25 * reach,
        depth * cos - c.x * sin - 0.06 + wave * 0.8 * Math.sin(t * rz * 1.7 + pz),
        c.r * size * (1 + 0.1 * Math.sin(t * rr * 1.9 + pr)),
      )
    })
  }
}
