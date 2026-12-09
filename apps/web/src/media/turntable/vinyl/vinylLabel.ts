/**
 * Adapted from rauchg/vinyl (https://github.com/rauchg/vinyl)
 * Copyright (c) 2026 Guillermo Rauch, MIT License
 *
 * The paper label at the centre of the record, drawn into a canvas and used as a texture.
 * Dark grey stock with visible grain and fibres, a little shelf wear, and cream ink.
 */

import { TAU, rng } from './vinylGeometry'

const S = 1024 // texture size; 100 mm label -> ~10 px per mm
const C = S / 2
const DARKEN = 0.4 // disc shader squares texels and has high key intensity
const INK = '#716d64'
const SANS = '"Helvetica Neue", Helvetica, Arial, sans-serif'
const MONO = 'ui-monospace, SFMono-Regular, Menlo, monospace'

let stock: HTMLCanvasElement | null = null

const sheet = (): HTMLCanvasElement => {
  const c = document.createElement('canvas')
  c.width = S
  c.height = S
  return c
}

function noise(n: number, R: () => number, asAlpha: boolean): HTMLCanvasElement {
  const c = document.createElement('canvas')
  c.width = n
  c.height = n
  const x = c.getContext('2d')
  if (!x) return c
  const d = x.createImageData(n, n)
  for (let i = 0; i < n * n; i++) {
    const v = R()
    const val = asAlpha ? 255 : 28 + v * 200
    d.data[i * 4] = val
    d.data[i * 4 + 1] = val
    d.data[i * 4 + 2] = val
    d.data[i * 4 + 3] = asAlpha ? v * 255 : 255
  }
  x.putImageData(d, 0, 0)
  return c
}

const stretch = (x: CanvasRenderingContext2D, tex: HTMLCanvasElement): void => {
  const m = S / tex.width
  x.drawImage(tex, -m, -m, S + 2 * m, S + 2 * m)
}

function paper(): HTMLCanvasElement {
  const c = sheet()
  const x = c.getContext('2d')
  if (!x) return c
  const R = rng(41)
  x.fillStyle = '#4c4c4e'
  x.fillRect(0, 0, S, S)
  x.imageSmoothingEnabled = true
  x.imageSmoothingQuality = 'high'
  x.globalCompositeOperation = 'overlay'
  for (const [n, a] of [
    [5, 0.34],
    [19, 0.24],
    [77, 0.18],
  ] as const) {
    x.globalAlpha = a
    stretch(x, noise(n, R, false))
  }
  x.globalCompositeOperation = 'source-over'
  for (let i = 0; i < 1500; i++) {
    const px = R() * S
    const py = R() * S
    const len = 5 + R() * 30
    const a = R() * TAU
    const b = a + (R() - 0.5) * 1.2
    x.globalAlpha = 1
    x.lineWidth = 0.5 + R() * 0.9
    x.strokeStyle =
      R() < 0.65 ? `rgba(255,250,240,${0.035 + R() * 0.075})` : `rgba(0,0,0,${0.06 + R() * 0.12})`
    x.beginPath()
    x.moveTo(px, py)
    x.quadraticCurveTo(
      px + Math.cos(b) * len * 0.5,
      py + Math.sin(b) * len * 0.5,
      px + Math.cos(a) * len,
      py + Math.sin(a) * len,
    )
    x.stroke()
  }
  const img = x.getImageData(0, 0, S, S)
  const p = img.data
  for (let i = 0; i < p.length; i += 4) {
    const g = (R() + R() - 1) * 15
    p[i] = (p[i] ?? 0) + g
    p[i + 1] = (p[i + 1] ?? 0) + g
    p[i + 2] = (p[i + 2] ?? 0) + g * 0.92
  }
  x.putImageData(img, 0, 0)

  let g = x.createRadialGradient(C, C, C * 0.4, C, C, C)
  g.addColorStop(0, 'rgba(0,0,0,0)')
  g.addColorStop(0.8, 'rgba(0,0,0,.10)')
  g.addColorStop(1, 'rgba(0,0,0,.34)')
  x.fillStyle = g
  x.fillRect(0, 0, S, S)

  g = x.createRadialGradient(C, C, 30, C, C, 110)
  g.addColorStop(0, 'rgba(255,250,240,.10)')
  g.addColorStop(1, 'rgba(255,250,240,0)')
  x.fillStyle = g
  x.fillRect(0, 0, S, S)

  x.lineCap = 'round'
  for (let i = 0; i < 46; i++) {
    const a = R() * TAU
    const r0 = 38 + R() * 26
    const r1 = r0 + 10 + R() * 55
    const bend = (R() - 0.5) * 0.9
    x.lineWidth = 0.7 + R() * 1.3
    x.strokeStyle = `rgba(255,250,240,${0.05 + R() * 0.13})`
    x.beginPath()
    x.moveTo(C + r0 * Math.cos(a), C + r0 * Math.sin(a))
    x.lineTo(C + r1 * Math.cos(a + bend), C + r1 * Math.sin(a + bend))
    x.stroke()
  }
  for (let i = 0; i < 30; i++) {
    const a = R() * TAU
    const r = 175 + R() * 330
    x.lineWidth = 0.6 + R() * 2.2
    x.strokeStyle = `rgba(255,250,240,${0.02 + R() * 0.05})`
    x.beginPath()
    x.arc(C, C, r, a, a + 0.15 + R() * 1.1)
    x.stroke()
  }
  for (let i = 0; i < 70; i++) {
    const px = R() * S
    const py = R() * S
    const r = 1 + R() * 5
    g = x.createRadialGradient(px, py, 0, px, py, r)
    g.addColorStop(0, `rgba(150,110,70,${0.08 + R() * 0.14})`)
    g.addColorStop(1, 'rgba(150,110,70,0)')
    x.fillStyle = g
    x.fillRect(px - r, py - r, 2 * r, 2 * r)
  }

  x.globalCompositeOperation = 'multiply'
  const d = Math.round(DARKEN * 255)
  x.fillStyle = `rgb(${d},${d},${d})`
  x.fillRect(0, 0, S, S)
  return c
}

function arcText(k: CanvasRenderingContext2D, text: string, r: number, gap: number): void {
  const chars = [...text]
  const adv = chars.map((ch) => k.measureText(ch).width + gap)
  let th = Math.PI / 2 + adv.reduce((a, b) => a + b, 0) / r / 2
  chars.forEach((ch, i) => {
    const step = adv[i] ?? 0
    th -= step / r / 2
    k.save()
    k.translate(C + r * Math.cos(th), C + r * Math.sin(th))
    k.rotate(th - Math.PI / 2)
    k.fillText(ch, 0, 0)
    k.restore()
    th -= step / r / 2
  })
}

export function drawLabel(title: string, artist?: string): HTMLCanvasElement {
  stock ??= paper()
  const c = sheet()
  const x = c.getContext('2d')
  if (!x) return c
  x.drawImage(stock, 0, 0)

  const layer = sheet()
  const k = layer.getContext('2d')
  if (!k) return c
  const R = rng(7)
  k.fillStyle = k.strokeStyle = INK
  k.textAlign = 'center'
  k.textBaseline = 'middle'
  k.lineWidth = 3
  k.beginPath()
  k.arc(C, C, 489, 0, TAU)
  k.stroke()
  k.lineWidth = 1.2
  k.beginPath()
  k.arc(C, C, 440, 0, TAU)
  k.stroke()

  // Centered geometric mark above the spindle (triangle pick / rauchg tribute silhouette)
  const w = 310
  const h = (w * Math.sqrt(3)) / 2
  const top = C - (2 * h) / 3
  k.beginPath()
  k.moveTo(C, top)
  k.lineTo(C + w / 2, top + h)
  k.lineTo(C - w / 2, top + h)
  k.closePath()
  k.fill()

  const kExt = k as CanvasRenderingContext2D & { letterSpacing?: string }
  k.font = `600 23px ${SANS}`
  if ('letterSpacing' in kExt) kExt.letterSpacing = '5px'
  k.fillText('OPENAXE', C - 285, C - 17)
  k.fillText('SIDE A', C - 285, C + 17)
  k.fillText('33⅓', C + 285, C - 17)
  k.fillText('RPM', C + 285, C + 17)
  if ('letterSpacing' in kExt) kExt.letterSpacing = '0px'

  const lines = [title || 'Untitled', artist || ''].filter(Boolean)
  lines.slice(0, 3).forEach((line, i) => {
    const dy = 210 + i * 44
    const maxW = Math.max(80, 2 * Math.sqrt(Math.max(1000, 425 * 425 - dy * dy)) - 44)
    k.font = i === 0 ? `600 29px ${MONO}` : `500 23px ${MONO}`
    k.fillText(line.slice(0, 36), C, C + dy, maxW)
  })

  k.font = `600 14px ${SANS}`
  arcText(k, 'DECK BY GUILLERMO RAUCH  ·  GITHUB.COM/RAUCHG/VINYL  ·  OPENAXE PLAYER', 464, 4.5)

  k.globalCompositeOperation = 'destination-out'
  k.imageSmoothingEnabled = true
  k.imageSmoothingQuality = 'high'
  k.globalAlpha = 0.3
  stretch(k, noise(46, R, true))
  for (let i = 0; i < 7000; i++) {
    const s = 0.6 + R() * 1.5
    k.globalAlpha = 0.1 + 0.45 * R()
    k.fillRect(R() * S, R() * S, s, s)
  }
  for (let i = 0; i < 44; i++) {
    const a = R() * TAU
    k.globalAlpha = 0.2 + 0.45 * R()
    k.lineWidth = 0.6 + R() * 1.2
    k.beginPath()
    k.arc(C, C, 60 + R() * 425, a, a + 0.05 + R() * 0.4)
    k.stroke()
  }
  k.lineCap = 'round'
  for (let i = 0; i < 16; i++) {
    const a = R() * TAU
    const r0 = 38 + R() * 20
    const r1 = r0 + 8 + R() * 34
    const bend = (R() - 0.5) * 0.9
    k.globalAlpha = 0.12 + 0.3 * R()
    k.lineWidth = 0.6 + R() * 0.9
    k.beginPath()
    k.moveTo(C + r0 * Math.cos(a), C + r0 * Math.sin(a))
    k.lineTo(C + r1 * Math.cos(a + bend), C + r1 * Math.sin(a + bend))
    k.stroke()
  }

  x.globalAlpha = 0.95
  x.drawImage(layer, 0, 0)
  x.globalAlpha = 1
  x.lineWidth = 3.5
  x.strokeStyle = 'rgba(0,0,0,.30)'
  x.beginPath()
  x.arc(C, C, 158, 0, TAU)
  x.stroke()
  x.lineWidth = 2
  x.strokeStyle = 'rgba(255,255,255,.03)'
  x.beginPath()
  x.arc(C, C, 162, 0, TAU)
  x.stroke()
  return c
}
