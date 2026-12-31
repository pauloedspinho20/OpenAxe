/**
 * How a block moves on the grid: at once with the pointer that drags it, and on a spring
 * whenever it goes somewhere else (onto a cell, off it, or to another one by any edit). A new target can
 * come at any time, and the block carries on from where it is at the speed it has.
 */

interface Offset {
  x: number
  y: number
}

/** Seconds one swing would take, and how much of the swing is damped away (1 is none left). */
const RESPONSE = 0.32
const DAMPING = 0.82
const STIFFNESS = (2 * Math.PI) / RESPONSE
const STEP = 1 / 240

const listeners = new Set<() => void>()

/** Runs in every frame in which a block has moved, for what is drawn between blocks. */
export function onGlideFrame(listener: () => void): () => void {
  listeners.add(listener)
  return () => void listeners.delete(listener)
}

const wantsStillness = () =>
  typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches

export class Glide {
  private target: Offset = { x: 0, y: 0 }
  /** How far the block still is from its target, and how fast that changes. */
  private rest = { x: 0, y: 0, vx: 0, vy: 0 }
  private frame: number | null = null
  private last = 0
  private readonly apply: (at: Offset | null) => void
  private readonly onRest: (() => void) | undefined

  /** `apply` gets the offset to draw at, or null once the block is back in its place. */
  constructor(apply: (at: Offset | null) => void, onRest?: () => void) {
    this.apply = apply
    this.onRest = onRest
  }

  /** Follow this offset; with `glide`, get there on the spring instead of at once. */
  moveTo(target: Offset, glide: boolean) {
    if (glide) {
      this.rest.x += this.target.x - target.x
      this.rest.y += this.target.y - target.y
    }
    this.target = target
    this.start()
  }

  /** Be at this offset now, at rest. */
  jumpTo(target: Offset) {
    this.target = target
    this.rest = { x: 0, y: 0, vx: 0, vy: 0 }
    this.draw()
    this.start()
  }

  /** Go home from an offset the block is seen at now. Draws it there right away. */
  comeFrom(from: Offset, velocity: Offset = { x: 0, y: 0 }) {
    this.target = { x: 0, y: 0 }
    this.rest = { ...from, vx: velocity.x, vy: velocity.y }
    this.draw()
    this.start()
  }

  get velocity(): Offset {
    return { x: this.rest.vx, y: this.rest.vy }
  }

  start() {
    if (this.frame !== null) return
    this.last = performance.now()
    this.frame = requestAnimationFrame(this.tick)
  }

  stop() {
    if (this.frame !== null) cancelAnimationFrame(this.frame)
    this.frame = null
  }

  private draw() {
    const x = this.target.x + this.rest.x
    const y = this.target.y + this.rest.y
    this.apply(x === 0 && y === 0 ? null : { x, y })
  }

  private readonly tick = (now: number) => {
    this.frame = null
    const { rest } = this
    const elapsed = Math.min(1 / 20, Math.max(STEP, (now - this.last) / 1000))
    this.last = now
    for (let t = 0; t < elapsed; t += STEP) {
      rest.vx -= (STIFFNESS * STIFFNESS * rest.x + 2 * DAMPING * STIFFNESS * rest.vx) * STEP
      rest.vy -= (STIFFNESS * STIFFNESS * rest.y + 2 * DAMPING * STIFFNESS * rest.vy) * STEP
      rest.x += rest.vx * STEP
      rest.y += rest.vy * STEP
    }
    const still = Math.hypot(rest.x, rest.y) < 0.2 && Math.hypot(rest.vx, rest.vy) < 5
    if (still || wantsStillness()) this.rest = { x: 0, y: 0, vx: 0, vy: 0 }
    else this.frame = requestAnimationFrame(this.tick)
    this.draw()
    listeners.forEach((listener) => listener())
    if (this.frame === null) this.onRest?.()
  }
}

const centre = (el: Element) => {
  const r = el.getBoundingClientRect()
  return { x: r.left + r.width / 2, y: r.top + r.height / 2 }
}

/** How far one element's middle is from another's. */
export function offsetBetween(from: Element, to: Element): Offset {
  const a = centre(from)
  const b = centre(to)
  return { x: b.x - a.x, y: b.y - a.y }
}

/**
 * Where blocks were seen when they were given other cells, by block id. The card drawn in
 * the new cell starts from there.
 */
const seenAt = new Map<
  string,
  Offset & { velocity: Offset; opacity: string; scale: string; focused: boolean }
>()
const glides = new WeakMap<Element, Glide>()

export function rememberPlace(blockId: string, el: Element) {
  const { opacity, scale } = getComputedStyle(el)
  seenAt.set(blockId, {
    ...centre(el),
    velocity: glides.get(el)?.velocity ?? { x: 0, y: 0 },
    opacity,
    scale,
    focused: el === document.activeElement,
  })
}

/** Glide a card into its cell from where its block was last seen, if it was just moved. */
export function glideFromPlace(blockId: string, card: HTMLElement, glide: Glide) {
  glides.set(card, glide)
  const seen = seenAt.get(blockId)
  const cell = card.parentElement
  if (!seen || !cell) return
  seenAt.delete(blockId)
  // Another cell draws another card, and arrow keys go to the one with the focus.
  if (seen.focused) card.focus({ preventScroll: true })
  const home = centre(cell)
  glide.comeFrom({ x: seen.x - home.x, y: seen.y - home.y }, seen.velocity)
  if (wantsStillness()) return
  card.animate?.([{ offset: 0, opacity: seen.opacity, scale: seen.scale }], {
    duration: 220,
    easing: 'ease-out',
  })
}

/** Shrink a removed block's card away: a copy of it, since React takes out the card itself. */
function shrinkAway(card: Element) {
  const cell = card.parentElement
  if (!cell || !card.animate || wantsStillness()) return
  const copy = card.cloneNode(true) as HTMLElement
  for (const el of [copy, ...copy.querySelectorAll('*')]) {
    for (const name of ['data-block-id', 'data-jack-id', 'data-tour', 'id'])
      el.removeAttribute(name)
  }
  copy.inert = true
  copy.setAttribute('aria-hidden', 'true')
  Object.assign(copy.style, { position: 'absolute', inset: '0', zIndex: '10' })
  cell.style.position = 'relative'
  cell.append(copy)
  const end = () => {
    copy.remove()
    cell.style.position = ''
  }
  const { opacity } = getComputedStyle(card)
  copy
    .animate([{ opacity }, { opacity: 0, scale: 0.6 }], { duration: 180, easing: 'ease-in' })
    .finished.then(end, end)
}

type Placed = readonly { id: string; row: number; col: number }[]

/**
 * Before a changed graph is drawn: note where the blocks that get another cell are now, so
 * that they glide from there, and let the removed ones shrink away.
 */
export function noteMoves(grid: Element, before: Placed, after: Placed) {
  if (before === after) return
  const next = new Map(after.map((b) => [b.id, b]))
  for (const was of before) {
    const now = next.get(was.id)
    if (now && now.row === was.row && now.col === was.col) continue
    const card = grid.querySelector(`[data-block-id="${CSS.escape(was.id)}"]`)
    // Without a size it isn't on screen.
    if (!card || card.getBoundingClientRect().width === 0) continue
    if (now) rememberPlace(was.id, card)
    else shrinkAway(card)
  }
}
