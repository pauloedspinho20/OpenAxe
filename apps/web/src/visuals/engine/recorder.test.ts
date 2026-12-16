import { afterEach, describe, expect, it, vi } from 'vitest'

import { avcLevelHex, pickMime } from '../../media/videoFormats'
import { computeVideoBitrate, startRecording } from './recorder'

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('avcLevelHex & pickMime', () => {
  it('selects H.264 levels across 720p, 1080p, and 4K at standard and high frame rates', () => {
    expect(avcLevelHex(1280, 720, 30)).toBe('28')
    expect(avcLevelHex(1280, 720, 120)).toBe('2a')
    expect(avcLevelHex(1920, 1080, 30)).toBe('28')
    expect(avcLevelHex(1920, 1080, 60)).toBe('2a')
    expect(avcLevelHex(1920, 1080, 90)).toBe('33')
    expect(avcLevelHex(1920, 1080, 120)).toBe('33')
    expect(avcLevelHex(1920, 1080, 144)).toBe('34')
    expect(avcLevelHex(1920, 1080, 240)).toBe('34')
    expect(avcLevelHex(3840, 2160, 30)).toBe('33')
    expect(avcLevelHex(3840, 2160, 60)).toBe('34')
    expect(avcLevelHex(3840, 2160, 120)).toBe('3c')
    expect(avcLevelHex(3840, 2160, 240)).toBe('3d')
  })

  it('keeps zero-arg pickMime backward compatible and uses hints when provided', () => {
    const isTypeSupported = vi.fn(() => true)
    vi.stubGlobal('MediaRecorder', { isTypeSupported })

    expect(pickMime()).toEqual({
      mime: 'video/mp4;codecs=avc1.640028,mp4a.40.2',
      ext: 'mp4',
    })
    expect(pickMime({ width: 1920, height: 1080, fps: 120 })).toEqual({
      mime: 'video/mp4;codecs=avc1.640033,mp4a.40.2',
      ext: 'mp4',
    })
    expect(pickMime({ width: 1920, height: 1080, fps: 240 })).toEqual({
      mime: 'video/mp4;codecs=avc1.640034,mp4a.40.2',
      ext: 'mp4',
    })
  })

  it('falls back to generic avc1/webm when explicit high AVC level is unsupported', () => {
    const mp4Fallback = vi.fn((m: string) => m === 'video/mp4;codecs=avc1,mp4a')
    vi.stubGlobal('MediaRecorder', { isTypeSupported: mp4Fallback })
    expect(pickMime({ width: 3840, height: 2160, fps: 120 })).toEqual({
      mime: 'video/mp4;codecs=avc1,mp4a',
      ext: 'mp4',
    })

    const webmFallback = vi.fn((m: string) => m === 'video/webm;codecs=vp9,opus')
    vi.stubGlobal('MediaRecorder', { isTypeSupported: webmFallback })
    expect(pickMime({ width: 1920, height: 1080, fps: 144 })).toEqual({
      mime: 'video/webm;codecs=vp9,opus',
      ext: 'webm',
    })
  })
})

describe('computeVideoBitrate', () => {
  it('scales with pixels and fps while honoring the 4 Mbps floor and 120 Mbps cap', () => {
    expect(computeVideoBitrate(320, 240, 30)).toBe(4_000_000)
    expect(computeVideoBitrate(1920, 1080, 120)).toBe(Math.round(1920 * 1080 * 120 * 0.15))
    expect(computeVideoBitrate(1920, 1080, 144)).toBe(Math.round(1920 * 1080 * 144 * 0.15))
    expect(computeVideoBitrate(1920, 1080, 240)).toBe(Math.round(1920 * 1080 * 240 * 0.15))
    expect(computeVideoBitrate(3840, 2160, 120)).toBe(120_000_000)
  })
})

describe('startRecording', () => {
  function setupRecorderMocks() {
    const track = { stop: vi.fn() }
    const videoStream = { getVideoTracks: () => [track] }
    const captureStream = vi.fn(() => videoStream)
    const canvas = {
      width: 1920,
      height: 1080,
      captureStream,
    } as unknown as HTMLCanvasElement

    const recorderInstances: { options: MediaRecorderOptions; start: ReturnType<typeof vi.fn> }[] =
      []
    class MockMediaRecorder {
      static isTypeSupported = vi.fn(() => true)
      state: RecordingState = 'inactive'
      ondataavailable: ((e: BlobEvent) => void) | null = null
      onstop: ((e: Event) => void) | null = null
      onerror: ((e: Event) => void) | null = null
      start = vi.fn(() => {
        this.state = 'recording'
      })
      stop = vi.fn(() => {
        this.state = 'inactive'
      })
      constructor(_stream: MediaStream, options: MediaRecorderOptions) {
        recorderInstances.push({ options, start: this.start })
      }
    }

    vi.stubGlobal('MediaRecorder', MockMediaRecorder)
    vi.stubGlobal(
      'MediaStream',
      class {
        tracks: unknown[]
        constructor(tracks: unknown[]) {
          this.tracks = tracks
        }
      },
    )

    return { canvas, captureStream, recorderInstances }
  }

  it('captures at fixed high FPS (120) with appropriate AVC level and bitrate', () => {
    const { canvas, captureStream, recorderInstances } = setupRecorderMocks()

    const rec = startRecording(canvas, 120, null)

    expect(captureStream).toHaveBeenCalledWith(120)
    expect(rec.mime).toBe('video/mp4;codecs=avc1.640033,mp4a.40.2')
    expect(recorderInstances[0]?.options.videoBitsPerSecond).toBe(
      computeVideoBitrate(1920, 1080, 120),
    )
  })

  it('captures at display rate (fps = 0) by calling captureStream() with no arguments and sizing from effectiveFps', () => {
    const { canvas, captureStream, recorderInstances } = setupRecorderMocks()

    const rec = startRecording(canvas, 0, null, { effectiveFps: 144 })

    expect(captureStream).toHaveBeenCalledWith()
    expect(captureStream.mock.calls[0]?.length).toBe(0)
    expect(rec.mime).toBe('video/mp4;codecs=avc1.640034,mp4a.40.2')
    expect(recorderInstances[0]?.options.videoBitsPerSecond).toBe(
      computeVideoBitrate(1920, 1080, 144),
    )
  })

  it('defaults to 60 fps sizing when display rate is used without effectiveFps', () => {
    const { canvas, captureStream, recorderInstances } = setupRecorderMocks()

    const rec = startRecording(canvas, 0, null)

    expect(captureStream).toHaveBeenCalledWith()
    expect(captureStream.mock.calls[0]?.length).toBe(0)
    expect(rec.mime).toBe('video/mp4;codecs=avc1.64002a,mp4a.40.2')
    expect(recorderInstances[0]?.options.videoBitsPerSecond).toBe(
      computeVideoBitrate(1920, 1080, 60),
    )
  })
})
