#!/usr/bin/env node
/**
 * Generates the OpenAxe logo and every icon derived from it.
 *
 *   node scripts/gen-brand-icons.mjs
 *
 * The mark is the HardwareKnob (packages/ui/src/primitives/HardwareKnob) with
 * the axe as a badge on its gold cap, standing in for the pointer;
 * openaxe-cap.svg is the cap alone. The interactive LogoKnob component reads
 * the same geometry from its generated logoGeometry.ts. The
 * SVG sources land in brand/; PNG/ICO/ICNS files are rendered from them with
 * the Playwright Chromium that apps/web installs. Never edit the outputs by
 * hand: change the geometry here and re-run. The landing's og-image.png is
 * separate: `node apps/landing/scripts/capture-screenshots.mjs --only=og`.
 */
import { mkdir, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import * as prettier from 'prettier'

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')

// --- Geometry (128x128 viewBox, same as HardwareKnob) -----------------------

const AXE =
  'M46 361 L181 343.2 L186.3 472 L261 260 L349.1 148.5 C354 142.5 358.5 137.3 362.5 137.3 C368 137.3 369 148 367 164.5 C381 169 407 153 418 142.4 C428 132.5 435 121 435 113.5 C435 110 433.5 108.6 431 108.4 L399.5 105.9 C391 105 384.5 102.5 380 97.5 L362.6 75.3 C355 86 348 99 344.6 108 C348.8 113 350 117.5 346.7 121.5 L244.5 247.8 Z'
/** Smallest circle around AXE, so it sits centred in the round cap. */
const AXE_CENTER = [242, 245]
const AXE_RADIUS = 233
/** Clockwise angle of the axe: the skirt turns with it, as with a pointer. */
const AXE_ANGLE = 42.8

// Larger than the component's 37 so the axe survives at favicon sizes.
const CAP_RADIUS = 44
const AXE_SCALE = (CAP_RADIUS * 0.92) / AXE_RADIUS
/** Extra outline weight, in viewBox units. */
const AXE_BOLD = 1.6

const DEG = Math.PI / 180
const round = (n) => Number(n.toFixed(2))
const polar = (angle, r) => `${round(64 + r * Math.sin(angle))} ${round(64 - r * Math.cos(angle))}`

/** Mirrors buildScallopedSkirtPath in HardwareKnob/geometry.ts. */
function skirtPath(scale) {
  const step = (Math.PI * 2) / 7
  const start = (k) => polar((k + 0.5) * step - 17.5 * DEG, 47.4 * scale)
  const parts = [`M ${start(0)}`]
  for (let k = 0; k < 7; k++) {
    const c = (k + 0.5) * step
    if (k > 0) parts.push(`Q ${polar(k * step, 45.6 * scale)} ${start(k)}`)
    parts.push(
      `L ${polar(c - 5.5 * DEG, 56.8 * scale)} Q ${polar(c, 58.8 * scale)} ${polar(c + 5.5 * DEG, 56.8 * scale)} L ${polar(c + 17.5 * DEG, 47.4 * scale)}`,
    )
  }
  parts.push(`Q ${polar(0, 45.6 * scale)} ${start(0)} Z`)
  return parts.join(' ')
}

// --- Light ------------------------------------------------------------------
// One top-left light, as in HardwareKnob: towards (47, 42) from the centre.

const LIGHT = (() => {
  const x = 47 - 64
  const y = 42 - 64
  const len = Math.hypot(x, y)
  return { x: x / len, y: y / len }
})()

/**
 * Mirrors buildScallopedSkirtFacets/facetFacing in HardwareKnob/geometry.ts and
 * LitFacets in variants.tsx: the skirt's edge split into faces, each lit by how
 * much it faces the light at the logo's angle, so the glints sit where the live
 * knob shows them at that angle.
 */
function skirtFacets(scale) {
  const step = (Math.PI * 2) / 7
  const point = (angle, r) => [64 + r * Math.sin(angle), 64 - r * Math.cos(angle)]
  const fmt = ([x, y]) => `${round(x)} ${round(y)}`
  const radial = (angle) => ({ nx: Math.sin(angle), ny: -Math.cos(angle) })
  const segment = (p, q) => {
    const len = Math.hypot(q[0] - p[0], q[1] - p[1])
    const nx = (q[1] - p[1]) / len
    const ny = -(q[0] - p[0]) / len
    const outward = nx * ((p[0] + q[0]) / 2 - 64) + ny * ((p[1] + q[1]) / 2 - 64) >= 0
    return outward ? { nx, ny } : { nx: -nx, ny: -ny }
  }
  const facets = []
  for (let k = 0; k < 7; k++) {
    const c = (k + 0.5) * step
    const flankStart = point(c - 17.5 * DEG, 47.4 * scale)
    const toothLeft = point(c - 5.5 * DEG, 56.8 * scale)
    const apex = point(c, 58.8 * scale)
    const toothRight = point(c + 5.5 * DEG, 56.8 * scale)
    const flankEnd = point(c + 17.5 * DEG, 47.4 * scale)
    const prevFlankEnd = point(c - step + 17.5 * DEG, 47.4 * scale)
    const valley = point(k * step, 45.6 * scale)
    facets.push(
      {
        d: `M${fmt(prevFlankEnd)}Q${fmt(valley)} ${fmt(flankStart)}`,
        ...radial(k * step),
        weight: 0.55,
      },
      { d: `M${fmt(flankStart)}L${fmt(toothLeft)}`, ...segment(flankStart, toothLeft), weight: 1 },
      { d: `M${fmt(toothLeft)}Q${fmt(apex)} ${fmt(toothRight)}`, ...radial(c), weight: 1 },
      { d: `M${fmt(toothRight)}L${fmt(flankEnd)}`, ...segment(toothRight, flankEnd), weight: 1 },
    )
  }
  return facets
}

function litFacets(scale, { glint, shade }) {
  const t = AXE_ANGLE * DEG
  return skirtFacets(scale)
    .map(({ d, nx, ny, weight }) => {
      const facing =
        (nx * Math.cos(t) - ny * Math.sin(t)) * LIGHT.x +
        (nx * Math.sin(t) + ny * Math.cos(t)) * LIGHT.y
      const lit = facing > 0 ? glint * weight * facing ** 6 : 0
      const dark = facing < 0 ? shade * -facing : 0
      if (lit < 0.01 && dark < 0.01) return ''
      return `<path d="${d}" stroke="${lit >= dark ? '#fff1dc' : '#000'}" stroke-opacity="${round(Math.max(lit, dark))}"/>`
    })
    .join('')
}

// --- Spun-brass cap: mirrors `.cap` in HardwareKnob.module.css ---------------

/**
 * The bow-tie highlight along the light axis: the CSS conic-gradient's stops,
 * as how much light and how much shadow it lays on the brass at each angle
 * (degrees clockwise from the light's direction). Every transition passes
 * through transparent, so the two never mix.
 */
const CAP_STREAK_FROM = -37.7
const CAP_STREAK_LIGHT = [
  [0, 0.8],
  [26, 0],
  [154, 0],
  [180, 0.5],
  [206, 0],
  [334, 0],
  [360, 0.8],
]
const CAP_STREAK_SHADE = [
  [0, 0],
  [26, 0],
  [90, 0.28],
  [154, 0],
  [206, 0],
  [270, 0.28],
  [334, 0],
  [360, 0],
]

function stopsAt(stops, angle) {
  const i = Math.max(
    1,
    stops.findIndex(([a]) => a >= angle),
  )
  const [a0, v0] = stops[i - 1]
  const [a1, v1] = stops[i]
  return v0 + (v1 - v0) * ((angle - a0) / (a1 - a0))
}

/** The brass under the streak: colour stops of a radial gradient. */
const BRASS_STOPS = [
  [0, '#e4cfa7'],
  [0.45, '#c4ae86'],
  [0.85, '#9c8660'],
  [1, '#8a7550'],
]

const mix = (from, to, amount) =>
  `#${[1, 3, 5]
    .map((i) => {
      const [a, b] = [from, to].map((color) => parseInt(color.slice(i, i + 2), 16))
      return Math.round(a + (b - a) * amount)
        .toString(16)
        .padStart(2, '0')
    })
    .join('')}`

const brassGradient = (id, tint = (color) => color) =>
  `<radialGradient id="${id}" gradientUnits="userSpaceOnUse" cx="${round(64 - 0.28 * CAP_RADIUS)}" cy="${round(64 - 0.4 * CAP_RADIUS)}" r="${round(1.897 * CAP_RADIUS)}">${BRASS_STOPS.map(([at, color]) => `<stop offset="${at}" stop-color="${tint(color)}"/>`).join('')}</radialGradient>`

/**
 * SVG has no conic gradient, so the streak is opaque wedges (overlapping, so no
 * seams) of brass with that angle's light and shadow mixed in. Not a mask over the
 * brass: Safari can draw an SVG image with its masks missing, which painted the
 * whole cap brown (docs/known-issues.md).
 */
function capStreak(count = 180) {
  const step = 360 / count
  const gradients = new Map()
  let before = 0
  const wedges = Array.from({ length: count }, (_, i) => {
    const light = stopsAt(CAP_STREAK_LIGHT, (i + 0.5) * step)
    const shade = stopsAt(CAP_STREAK_SHADE, (i + 0.5) * step)
    const strength = light + shade
    const previous = before
    before = strength
    // Bare brass already lies underneath; one such wedge ends the lobe before it.
    if (strength === 0 && previous === 0) return ''
    const key = `${light.toFixed(3)}|${shade.toFixed(3)}`
    if (strength > 0 && !gradients.has(key)) {
      const id = `brass-${gradients.size}`
      const tint = (color) => mix(mix(color, '#fff8e2', light), '#30220e', shade)
      gradients.set(key, { id, def: brassGradient(id, tint) })
    }
    const from = polar((CAP_STREAK_FROM + i * step) * DEG, CAP_RADIUS + 1)
    const to = polar((CAP_STREAK_FROM + (i + 2) * step) * DEG, CAP_RADIUS + 1)
    return `<path d="M64 64L${from}L${to}Z" fill="url(#${gradients.get(key)?.id ?? 'brass'})"/>`
  })
  return { defs: [...gradients.values()].map(({ def }) => def).join(''), body: wedges.join('') }
}

const CAP_STREAK = capStreak()

/**
 * Lathe rings at 1.5% each way. The live cap spaces them 3px apart, so a
 * smaller knob gets fewer; at icon sizes one ring per viewBox unit reads the
 * same on the large icons and averages out to nothing on the small ones.
 */
function capRings(pitch = 1) {
  const rings = []
  for (let r = pitch / 4; r < CAP_RADIUS; r += pitch) {
    rings.push(
      `<circle r="${round(r)}" stroke="#fff6de" stroke-opacity=".015" stroke-width="${pitch / 2}"/>`,
      `<circle r="${round(r + pitch / 2)}" stroke="#3c2c16" stroke-opacity=".015" stroke-width="${pitch / 2}"/>`,
    )
  }
  return `<g transform="translate(64 64)" fill="none">${rings.join('')}</g>`
}

/** An inset shadow (CSS box-shadow: inset dx dy blur colour) on the cap. */
const capInset = (dx, dy, filter, color, opacity) =>
  `<path d="M-64-64H192V192H-64ZM${round(64 - CAP_RADIUS + dx)} ${round(64 + dy)}a${CAP_RADIUS} ${CAP_RADIUS} 0 1 0 ${CAP_RADIUS * 2} 0a${CAP_RADIUS} ${CAP_RADIUS} 0 1 0 ${-CAP_RADIUS * 2} 0Z" fill-rule="evenodd" fill="${color}" fill-opacity="${opacity}" filter="url(#${filter})"/>`

// --- Badge (the axe on the cap) ---------------------------------------------
// The one definition of how the badge looks. The icons are drawn from it, and
// logoGeometry.ts hands it to the interactive LogoKnob, so edit it only here.

/**
 * Shading copies of the axe under the badge, back to front. dx/dy are offsets
 * in the 128x128 viewBox, applied outside the rotation so the light stays put
 * while the axe turns. Empty for a flat badge. The raised look was:
 *   { dx: 1.5, dy: 1.9, color: '#4a3a1c', opacity: 0.28 },
 *   { dx: 0.9, dy: 1.1, color: '#3a2c14', opacity: 0.5 },
 *   { dx: -0.45, dy: -0.55, color: '#fff6dc', opacity: 0.9 },
 */
const BADGE_SHADING = []
/** The badge's own fill, a gradient across the axe in AXE's source coordinates. */
const BADGE_GRADIENT = { x1: 150, y1: 90, x2: 330, y2: 420, stops: ['#3b352b', '#14110d'] }
/** The badge lets this much of itself through, so the cap's gold and brushed texture show in it. */
const BADGE_OPACITY = 0.85

const axeTransform = (dx = 0, dy = 0) =>
  `translate(${round(64 + dx)} ${round(64 + dy)}) scale(${AXE_SCALE.toFixed(4)}) translate(${-AXE_CENTER[0]} ${-AXE_CENTER[1]})`
const axeStroke = (paint) =>
  `stroke="${paint}" stroke-width="${round(AXE_BOLD / AXE_SCALE)}" stroke-miterlimit="3"`
const axe = (dx, dy, paint, opacity = 1) =>
  `<use href="#axe" transform="${axeTransform(dx, dy)}" fill="${paint}" ${axeStroke(paint)}${opacity < 1 ? ` opacity="${opacity}"` : ''}/>`

const DEFS = `<defs>
<radialGradient id="skirt" gradientUnits="userSpaceOnUse" cx="47" cy="42" r="84"><stop stop-color="#3d3936"/><stop offset=".55" stop-color="#272321"/><stop offset="1" stop-color="#161413"/></radialGradient>
<linearGradient id="badge" gradientUnits="userSpaceOnUse" x1="${BADGE_GRADIENT.x1}" y1="${BADGE_GRADIENT.y1}" x2="${BADGE_GRADIENT.x2}" y2="${BADGE_GRADIENT.y2}">${BADGE_GRADIENT.stops.map((color, i, all) => `<stop offset="${round(i / (all.length - 1))}" stop-color="${color}"/>`).join('')}</linearGradient>
<linearGradient id="tile" x2="0" y2="1"><stop stop-color="#2b2b2b"/><stop offset="1" stop-color="#101010"/></linearGradient>
${brassGradient('brass')}
<filter id="blur-bevel" x="-50%" y="-50%" width="200%" height="200%"><feGaussianBlur stdDeviation=".6"/></filter>
<filter id="blur-bevel-dark" x="-50%" y="-50%" width="200%" height="200%"><feGaussianBlur stdDeviation="1"/></filter>
<filter id="blur-drop" x="-50%" y="-50%" width="200%" height="200%"><feGaussianBlur stdDeviation="1"/></filter>
${CAP_STREAK.defs}
<clipPath id="cap"><circle cx="64" cy="64" r="${CAP_RADIUS}"/></clipPath>
<path id="axe" d="${AXE}"/>
</defs>`

const SKIRT = `<g transform="rotate(${AXE_ANGLE} 64 64)">
<path d="${skirtPath(1.05)}" fill="none" stroke="#8a837c" stroke-opacity=".75" stroke-width="1.6"/>
<path d="${skirtPath(1.04)}" fill="url(#skirt)"/>
<path d="${skirtPath(0.965)}" fill="none" stroke="#7a746f" stroke-opacity=".22" stroke-width="1.4" stroke-linejoin="round"/>
<g fill="none" stroke-linecap="round" stroke-width="1.2">${litFacets(0.965, { glint: 0.55, shade: 0 })}</g>
<g fill="none" stroke-linecap="round" stroke-width="1.6">${litFacets(1.03, { glint: 0.85, shade: 0.35 })}</g>
</g>`
const CAP = `<circle cx="64" cy="65" r="${CAP_RADIUS}" fill="#000" fill-opacity=".45" filter="url(#blur-drop)"/>
<circle cx="64" cy="64" r="${CAP_RADIUS + 1.5}" fill="#181411" fill-opacity=".8"/>
<g clip-path="url(#cap)">
<circle cx="64" cy="64" r="${CAP_RADIUS}" fill="url(#brass)"/>
${CAP_STREAK.body}
${capRings()}
${capInset(1.2, 1.6, 'blur-bevel', '#fff9e4', 0.55)}
${capInset(-1.2, -1.8, 'blur-bevel-dark', '#2a1e0c', 0.55)}
</g>
${BADGE_SHADING.map(({ dx, dy, color, opacity }) => `${axe(dx, dy, color, opacity)}\n`).join('')}${axe(0, 0, 'url(#badge)', BADGE_OPACITY)}`
const KNOB = `${SKIRT}\n${CAP}`

const svg = (body) =>
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 128 128" role="img" aria-label="OpenAxe">\n<!-- Generated by scripts/gen-brand-icons.mjs. Do not edit. -->\n${body}\n</svg>\n`
const scaled = (scale, body) =>
  `<g transform="translate(${round(64 - 64 * scale)} ${round(64 - 64 * scale)}) scale(${scale})">${body}</g>`

const LOGO = svg(`${DEFS}\n${KNOB}`)
/** The gold cap alone, filling the canvas. */
const CAP_LOGO = svg(`${DEFS}\n${scaled(1.38, CAP)}`)
/** Full-bleed square for platforms that apply their own mask. */
const SQUARE = svg(
  `${DEFS}\n<rect width="128" height="128" fill="url(#tile)"/>\n${scaled(0.78, KNOB)}`,
)
/** Rounded tile. macOS icons keep a ~10% margin around their artwork. */
const TILE_BODY = `<rect x=".5" y=".5" width="127" height="127" rx="28" fill="url(#tile)" stroke="#3a3a3a"/>\n${scaled(0.84, KNOB)}`
const TILE = svg(`${DEFS}\n${TILE_BODY}`)
const MAC = svg(`${DEFS}\n${scaled(0.805, TILE_BODY)}`)
/** Single-colour: skirt silhouette, cap ring and axe. Recolour via `fill`. */
const MONO =
  svg(`<mask id="cut"><rect width="128" height="128" fill="#fff"/><circle cx="64" cy="64" r="${CAP_RADIUS}" fill="#000"/><path d="${AXE}" transform="${axeTransform()}" fill="#fff" ${axeStroke('#fff')}/></mask>
<g mask="url(#cut)"><path d="${skirtPath(1.05)}" transform="rotate(${AXE_ANGLE} 64 64)"/><circle cx="64" cy="64" r="${CAP_RADIUS}"/></g>`)
const ANDROID_BACKGROUND = svg(`${DEFS}\n<rect width="128" height="128" fill="url(#tile)"/>`)

const ANDROID_XML = `<?xml version="1.0" encoding="utf-8"?>
<!-- Flat knob + axe mark, inside the adaptive icon's 66dp safe circle.
     Generated by scripts/gen-brand-icons.mjs. Do not edit. -->
<vector xmlns:android="http://schemas.android.com/apk/res/android"
    android:width="108dp"
    android:height="108dp"
    android:viewportWidth="108"
    android:viewportHeight="108">
  <group
      android:translateX="21.06"
      android:translateY="21.06"
      android:scaleX="0.5147"
      android:scaleY="0.5147">
    <group android:pivotX="64" android:pivotY="64" android:rotation="${AXE_ANGLE}">
      <path
          android:fillColor="#272321"
          android:strokeColor="#8a837c"
          android:strokeWidth="1.6"
          android:pathData="${skirtPath(1.05)}" />
    </group>
    <path
        android:fillColor="#d2bc96"
        android:pathData="M${64 - CAP_RADIUS} 64 a${CAP_RADIUS} ${CAP_RADIUS} 0 1 1 ${CAP_RADIUS * 2} 0 a${CAP_RADIUS} ${CAP_RADIUS} 0 1 1 ${-CAP_RADIUS * 2} 0 Z" />
    <group
        android:translateX="${round(64 - AXE_CENTER[0] * AXE_SCALE)}"
        android:translateY="${round(64 - AXE_CENTER[1] * AXE_SCALE)}"
        android:scaleX="${AXE_SCALE.toFixed(4)}"
        android:scaleY="${AXE_SCALE.toFixed(4)}">
      <path
          android:fillColor="#232017"
          android:fillAlpha="${BADGE_OPACITY}"
          android:strokeColor="#232017"
          android:strokeAlpha="${BADGE_OPACITY}"
          android:strokeWidth="${round(AXE_BOLD / AXE_SCALE)}"
          android:pathData="${AXE}" />
    </group>
  </group>
</vector>
`

// --- Wordmark (100-unit cap height) -----------------------------------------

const STEM = 18
/** Half the width of the stencil cuts. */
const CUT = 3

/** Outlines an open polyline with mitred corners, as one closed polygon. */
function bar(...points) {
  const half = STEM / 2
  const normals = points.slice(1).map(([x, y], i) => {
    const [px, py] = points[i]
    const length = Math.hypot(x - px, y - py)
    return [-(y - py) / length, (x - px) / length]
  })
  const side = (sign) =>
    points.map(([x, y], i) => {
      const a = normals[Math.max(i - 1, 0)]
      const b = normals[Math.min(i, normals.length - 1)]
      const k = (sign * half) / (1 + a[0] * b[0] + a[1] * b[1])
      return [x + (a[0] + b[0]) * k, y + (a[1] + b[1]) * k]
    })
  return [...side(1), ...side(-1).reverse()]
}

/** Chamfered stencil capitals: [advance width, polygons]. */
const LETTERS = (() => {
  const W = 78
  const chamfer = 14
  const near = STEM / 2
  const far = 100 - near
  const inner = STEM + CUT * 2
  const stem = (x) => bar([x, 100], [x, 0])
  /** Top-right (or, mirrored, left) bracket shared by O and A. */
  const bracket = (mirror, foot) => {
    const at = (x, y) => [mirror ? W - x : x, y]
    const top = [at(W / 2 - CUT, near), at(near + chamfer, near), at(near, near + chamfer)]
    return foot
      ? bar(...top, at(near, 100))
      : bar(...top, at(near, far - chamfer), at(near + chamfer, far), at(W / 2 - CUT, far))
  }
  const P = W - 4 - near
  const E = W - 10
  const X = W + 4
  const arm = STEM * 1.25
  const gap = CUT * 1.5
  const armHalf = [
    [0, 0],
    [arm, 0],
    [X / 2 + arm * 0.06 - gap, 50 - arm * 0.62 - gap * 0.3],
    [X / 2 - arm * 0.56 - gap, 50 + arm * 0.02],
  ]
  return {
    O: [W, [bracket(false, false), bracket(true, false)]],
    P: [
      W - 4,
      [
        stem(near),
        bar(
          [inner, near],
          [P - chamfer, near],
          [P, near + chamfer],
          [P, 60 - chamfer],
          [P - chamfer, 60],
          [inner, 60],
        ),
      ],
    ],
    E: [
      E,
      [
        stem(near),
        bar([inner, near], [E, near]),
        bar([inner, 50], [E - 8, 50]),
        bar([inner, far], [E, far]),
      ],
    ],
    N: [
      W,
      [
        stem(near),
        stem(W - near),
        [
          [inner, 0],
          [W - inner, 64],
          [W - inner, 100],
          [inner, 36],
        ],
      ],
    ],
    A: [W, [bracket(false, true), bracket(true, true), bar([inner, 62], [W - inner, 62])]],
    X: [
      X,
      [
        [
          [X, 0],
          [X - arm, 0],
          [0, 100],
          [arm, 100],
        ],
        armHalf,
        armHalf.map(([x, y]) => [X - x, 100 - y]),
      ],
    ],
  }
})()

const LETTER_GAP = 12
/** Sets a word starting at `x`; returns its path and where the next starts. */
function setWord(text, x) {
  let path = ''
  for (const letter of text) {
    const [width, polygons] = LETTERS[letter]
    for (const polygon of polygons) {
      path += `M${polygon.map(([px, py]) => `${round(px + x)} ${round(py)}`).join('L')}Z`
    }
    x += width + LETTER_GAP
  }
  return [path, x]
}
const [OPEN_PATH, axeStart] = setWord('OPEN', 0)
const [AXE_WORD_PATH, wordEnd] = setWord('AXE', axeStart)
const WORD_WIDTH = wordEnd - LETTER_GAP

/** OPEN in ink, AXE in the cap's gold (the --brand-gold token in packages/ui). */
const WORD_COLORS = { dark: ['#eeece6', '#d2bc96'], light: ['#1b1916', '#806b46'] }
const doc = (viewBox, body) =>
  LOGO.replace('viewBox="0 0 128 128"', `viewBox="${viewBox}"`).replace(
    /(Do not edit\. -->\n)[\s\S]*(<\/svg>\n)$/,
    (_, head, tail) => `${head}${body}\n${tail}`,
  )
const lettering = ([open, axe]) =>
  `<path d="${OPEN_PATH}" fill="${open}"/>\n<path d="${AXE_WORD_PATH}" fill="${axe}"/>`
/** `theme` is the background the file is meant for. */
const wordmark = (theme) => doc(`0 0 ${WORD_WIDTH} 100`, lettering(WORD_COLORS[theme]))
const lockup = (theme) =>
  doc(
    `0 0 ${WORD_WIDTH + 212} 176`,
    `${DEFS}\n<g transform="scale(1.375)">${KNOB}</g>\n<g transform="translate(208 38)">${lettering(WORD_COLORS[theme])}</g>`,
  )
/** Referenced with <use>, so each half takes its colour from the page's CSS. */
const WORDMARK_SPRITE = doc(
  `0 0 ${WORD_WIDTH} 100`,
  `<path id="open" d="${OPEN_PATH}"/>\n<path id="axe" d="${AXE_WORD_PATH}"/>`,
)

// --- Containers -------------------------------------------------------------

/** ICO directory with PNG payloads. */
function ico(entries) {
  const header = Buffer.alloc(6 + 16 * entries.length)
  header.writeUInt16LE(1, 2)
  header.writeUInt16LE(entries.length, 4)
  let offset = header.length
  entries.forEach(([size, png], i) => {
    const at = 6 + 16 * i
    header.writeUInt8(size % 256, at)
    header.writeUInt8(size % 256, at + 1)
    header.writeUInt16LE(1, at + 4)
    header.writeUInt16LE(32, at + 6)
    header.writeUInt32LE(png.length, at + 8)
    header.writeUInt32LE(offset, at + 12)
    offset += png.length
  })
  return Buffer.concat([header, ...entries.map(([, png]) => png)])
}

const chunk = (type, data) => {
  const head = Buffer.alloc(8)
  head.write(type, 'ascii')
  head.writeUInt32BE(data.length + 8, 4)
  return Buffer.concat([head, data])
}
const icns = (entries) =>
  chunk('icns', Buffer.concat(entries.map(([type, png]) => chunk(type, png))))

// --- Output -----------------------------------------------------------------

async function write(file, data) {
  const target = path.join(repoRoot, file)
  await mkdir(path.dirname(target), { recursive: true })
  await writeFile(target, data)
  console.log(`wrote ${file}`)
}

const GEOMETRY_FILE = 'packages/ui/src/primitives/LogoKnob/logoGeometry.ts'
async function geometryModule() {
  const file = path.join(repoRoot, GEOMETRY_FILE)
  return prettier.format(
    `// Generated by scripts/gen-brand-icons.mjs. Do not edit.
/** Axe outline, in its own source coordinates. */
export const AXE_PATH = '${AXE}'
/** Places AXE_PATH centred on the origin, sized for a cap of LOGO_CAP_RADIUS. */
export const AXE_TRANSFORM = 'scale(${AXE_SCALE.toFixed(4)}) translate(${-AXE_CENTER[0]} ${-AXE_CENTER[1]})'
export const AXE_STROKE_WIDTH = ${round(AXE_BOLD / AXE_SCALE)}
/** Clockwise angle the axe points at in the artwork, in degrees from 12 o'clock. */
export const AXE_ANGLE = ${AXE_ANGLE}
/** Cap radius in the knob's 128x128 viewBox. */
export const LOGO_CAP_RADIUS = ${CAP_RADIUS}

export interface BadgeLayer {
  dx: number
  dy: number
  color: string
  opacity: number
}
/** Shading copies of the axe under the badge, back to front; offsets stay unrotated. */
export const BADGE_SHADING: readonly BadgeLayer[] = ${JSON.stringify(BADGE_SHADING)}
/** The badge's fill: a gradient across the axe, in AXE_PATH's coordinates. */
export const BADGE_GRADIENT = ${JSON.stringify(BADGE_GRADIENT)} as const
/** Opacity of the badge over the cap. */
export const BADGE_OPACITY = ${BADGE_OPACITY}
`,
    { ...(await prettier.resolveConfig(file)), filepath: file },
  )
}

const WORDMARK_FILE = 'packages/ui/src/shared/Wordmark/wordmarkGeometry.ts'
async function wordmarkModule() {
  const file = path.join(repoRoot, WORDMARK_FILE)
  return prettier.format(
    `// Generated by scripts/gen-brand-icons.mjs. Do not edit.
export const WORDMARK_VIEWBOX = '0 0 ${WORD_WIDTH} 100'
export const WORDMARK_OPEN_PATH = '${OPEN_PATH}'
export const WORDMARK_AXE_PATH = '${AXE_WORD_PATH}'
`,
    { ...(await prettier.resolveConfig(file)), filepath: file },
  )
}

const pwEntry = path.join(repoRoot, 'apps/web/node_modules/playwright/index.mjs')
const { chromium } = await import(pathToFileURL(pwEntry).href)
const browser = await chromium.launch()
const page = await browser.newPage()

async function png(source, size) {
  await page.setViewportSize({ width: size, height: size })
  const uri = `data:image/svg+xml;base64,${Buffer.from(source).toString('base64')}`
  await page.setContent(
    `<style>body{margin:0}img{display:block;width:${size}px;height:${size}px}</style><img src="${uri}">`,
  )
  await page.locator('img').evaluate((img) => img.decode())
  // Clip keeps sizes below Chromium's minimum viewport exact.
  return page.screenshot({
    omitBackground: true,
    clip: { x: 0, y: 0, width: size, height: size },
  })
}
// --- Cropping ---------------------------------------------------------------
// Icons are cropped to what they actually draw, so no file carries empty
// margin a tool could trim. Measured from a render rather than computed: the
// skirt's curves, strokes and the rotation make an exact bound fiddly.

const viewBoxOf = (source) =>
  source
    .match(/viewBox="([^"]+)"/)[1]
    .split(/\s+/)
    .map(Number)
const withViewBox = (source, [x, y, w, h]) =>
  source.replace(/viewBox="[^"]+"/, `viewBox="${[x, y, w, h].map(round).join(' ')}"`)

/** Bounds of the drawn pixels, in viewBox units: [x, y, w, h]. */
async function drawnBounds(source, resolution = 2048) {
  const [vx, vy, vw, vh] = viewBoxOf(source)
  const width = resolution
  const height = Math.round((resolution * vh) / vw)
  const uri = `data:image/svg+xml;base64,${Buffer.from(source).toString('base64')}`
  const [x0, y0, x1, y1] = await page.evaluate(
    async ({ uri, width, height }) => {
      const img = new Image()
      img.src = uri
      await img.decode()
      const ctx = new OffscreenCanvas(width, height).getContext('2d')
      ctx.drawImage(img, 0, 0, width, height)
      const data = ctx.getImageData(0, 0, width, height).data
      let [left, top, right, bottom] = [width, height, -1, -1]
      for (let y = 0; y < height; y++)
        for (let x = 0; x < width; x++)
          if (data[(y * width + x) * 4 + 3] > 0) {
            left = Math.min(left, x)
            right = Math.max(right, x + 1)
            top = Math.min(top, y)
            bottom = Math.max(bottom, y + 1)
          }
      return [left, top, right, bottom]
    },
    { uri, width, height },
  )
  const sx = vw / width
  const sy = vh / height
  return [vx + x0 * sx, vy + y0 * sy, (x1 - x0) * sx, (y1 - y0) * sy]
}

/** Crops to the drawn artwork; `square` keeps a square centred on it. */
async function cropped(source, { square = true } = {}) {
  const [x, y, w, h] = await drawnBounds(source)
  if (!square) return withViewBox(source, [x, y, w, h])
  const side = Math.max(w, h)
  return withViewBox(source, [x + w / 2 - side / 2, y + h / 2 - side / 2, side, side])
}

/**
 * Android adaptive layers: a 108dp canvas of which a centred 66dp circle is
 * always visible. Sizes the (round) artwork to that circle's diameter.
 */
async function adaptive(source) {
  const [x, y, w, h] = await drawnBounds(source)
  const side = (Math.max(w, h) * 108) / 66
  return withViewBox(source, [x + w / 2 - side / 2, y + h / 2 - side / 2, side, side])
}

const sized = (source, sizes) =>
  sizes.reduce(async (acc, s) => [...(await acc), [s, await png(source, s)]], Promise.resolve([]))

try {
  // SQUARE, TILE and MAC are left as drawn: the first two fill their canvas,
  // and MAC's margin is Apple's icon grid (the OS adds the shadow there).
  const logo = await cropped(LOGO)
  const cap = await cropped(CAP_LOGO)
  const mono = await cropped(MONO)
  const androidForeground = await adaptive(LOGO)
  const androidMono = await adaptive(MONO)

  await write('brand/openaxe-logo.svg', logo)
  await write('brand/openaxe-cap.svg', cap)
  await write('brand/openaxe-tile.svg', TILE)
  await write('brand/openaxe-square.svg', SQUARE)
  await write('brand/openaxe-mono.svg', mono)

  for (const theme of ['dark', 'light']) {
    await write(
      `brand/openaxe-wordmark-on-${theme}.svg`,
      await cropped(wordmark(theme), { square: false }),
    )
    await write(
      `brand/openaxe-lockup-on-${theme}.svg`,
      await cropped(lockup(theme), { square: false }),
    )
  }
  await write('apps/landing/public/wordmark.svg', WORDMARK_SPRITE)
  await write(WORDMARK_FILE, await wordmarkModule())

  await write(GEOMETRY_FILE, await geometryModule())
  await write('packages/ui/src/shared/Wordmark/assets/openaxe-logo.svg', logo)
  for (const app of ['web', 'landing']) {
    const dir = `apps/${app}/public`
    // Favicons are the cap alone: the knob's skirt is mush at 16-32 px.
    await write(`${dir}/favicon.svg`, cap)
    for (const size of [16, 32]) {
      await write(`${dir}/icons/openaxe-${size}.png`, await png(cap, size))
    }
    // The full knob, for pages that show the logo itself.
    await write(`${dir}/logo.svg`, logo)
    for (const size of [192, 256, 512]) {
      await write(`${dir}/icons/openaxe-${size}.png`, await png(logo, size))
    }
    await write(`${dir}/icons/openaxe-180.png`, await png(SQUARE, 180))
    for (const size of [192, 512]) {
      await write(`${dir}/icons/openaxe-maskable-${size}.png`, await png(SQUARE, size))
    }
  }
  // Root-level copies that browsers and older links request directly.
  await write('apps/web/public/favicon.ico', ico(await sized(cap, [16, 32])))
  await write('apps/web/public/apple-touch-icon.png', await png(SQUARE, 180))
  await write('apps/web/public/logo.png', await png(logo, 512))
  for (const size of [192, 512]) {
    await write(`apps/web/public/icon-${size}.png`, await png(logo, size))
    await write(`apps/web/public/icon-${size}-maskable.png`, await png(SQUARE, size))
  }

  await write('apps/desktop/packaging/openaxe-256.png', await png(logo, 256))
  await write('packages/vst3/assets/branding/openaxe-256.png', await png(logo, 256))
  await write(
    'apps/desktop/packaging/openaxe.ico',
    ico(await sized(logo, [16, 32, 48, 64, 128, 256])),
  )
  const mac = Object.fromEntries(await sized(MAC, [32, 64, 128, 256, 512, 1024]))
  await write(
    'apps/desktop/packaging/openaxe.icns',
    icns([
      ['ic11', mac[32]],
      ['ic12', mac[64]],
      ['ic07', mac[128]],
      ['ic13', mac[256]],
      ['ic08', mac[256]],
      ['ic14', mac[512]],
      ['ic09', mac[512]],
      ['ic10', mac[1024]],
    ]),
  )

  const ios = 'apps/ios/OpenAxe/Assets.xcassets/AppIcon.appiconset'
  const iosSizes = {
    'AppIcon-20@2x': 40,
    'AppIcon-20@2x~ipad': 40,
    'AppIcon-20@3x': 60,
    'AppIcon-20~ipad': 20,
    'AppIcon-29': 29,
    'AppIcon-29@2x': 58,
    'AppIcon-29@2x~ipad': 58,
    'AppIcon-29@3x': 87,
    'AppIcon-29~ipad': 29,
    'AppIcon-40@2x': 80,
    'AppIcon-40@2x~ipad': 80,
    'AppIcon-40@3x': 120,
    'AppIcon-40~ipad': 40,
    'AppIcon-60@2x~car': 120,
    'AppIcon-60@3x~car': 180,
    'AppIcon-83.5@2x~ipad': 167,
    'AppIcon@2x': 120,
    'AppIcon@2x~ipad': 152,
    'AppIcon@3x': 180,
    'AppIcon~ios-marketing': 1024,
    'AppIcon~ipad': 76,
  }
  for (const [name, size] of Object.entries(iosSizes)) {
    await write(`${ios}/${name}.png`, await png(SQUARE, size))
  }

  const android = 'apps/android/OpenAxe'
  await write(`${android}/play_store_512.png`, await png(SQUARE, 512))
  await write(`${android}/res/drawable/openaxe_icon_foreground.xml`, ANDROID_XML)
  for (const [density, scale] of Object.entries({
    mdpi: 1,
    hdpi: 1.5,
    xhdpi: 2,
    xxhdpi: 3,
    xxxhdpi: 4,
  })) {
    const dir = `${android}/res/mipmap-${density}`
    await write(`${dir}/ic_launcher.png`, await png(logo, 48 * scale))
    await write(`${dir}/ic_launcher_background.png`, await png(ANDROID_BACKGROUND, 108 * scale))
    await write(`${dir}/ic_launcher_foreground.png`, await png(androidForeground, 108 * scale))
    await write(`${dir}/ic_launcher_monochrome.png`, await png(androidMono, 108 * scale))
  }
} finally {
  await browser.close()
}
