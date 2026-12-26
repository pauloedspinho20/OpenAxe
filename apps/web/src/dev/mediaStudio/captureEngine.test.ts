import { describe, expect, it } from 'vitest'
import { computeCropRect, pickRecordingMimeType, stripDataUrlPrefix } from './captureEngine'

describe('computeCropRect', () => {
  it('scales CSS pixels to HiDPI frame coordinates and adds padding', () => {
    const rect = computeCropRect(
      { left: 100, top: 50, width: 400, height: 200 },
      { width: 1440, height: 900 },
      { width: 2880, height: 1800 },
      16,
    )
    expect(rect).toEqual({
      x: 168,
      y: 68,
      width: 864,
      height: 464,
    })
  })

  it('clamps crop rectangle inside frame bounds', () => {
    const rect = computeCropRect(
      { left: 4, top: 2, width: 1436, height: 898 },
      { width: 1440, height: 900 },
      { width: 1440, height: 900 },
      24,
    )
    expect(rect).toEqual({
      x: 0,
      y: 0,
      width: 1440,
      height: 900,
    })
  })
})

describe('pickRecordingMimeType', () => {
  it('falls back cleanly when MediaRecorder is unavailable in jsdom', () => {
    expect(pickRecordingMimeType('webm')).toBe('video/webm')
    expect(pickRecordingMimeType('mp4')).toBe('video/webm')
  })
})

describe('stripDataUrlPrefix', () => {
  it('strips full prefix even when MIME type contains a comma in codecs=vp9,opus', () => {
    const dataUrl = 'data:video/webm;codecs=vp9,opus;base64,GkXfo59ChoEB'
    expect(stripDataUrlPrefix(dataUrl)).toBe('GkXfo59ChoEB')
  })
})
