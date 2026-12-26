import type { CapturedArtifact } from './types'

export interface PixelRect {
  x: number
  y: number
  width: number
  height: number
}

interface CropTargetApi {
  fromElement: (element: Element) => Promise<unknown>
}

interface BrowserCaptureMediaStreamTrack extends MediaStreamTrack {
  cropTo?: (target: unknown) => Promise<void>
}

/**
 * Pure helper to compute a clamped source crop rectangle in captured video
 * frame coordinates given an element's CSS bounding rect and the video dimensions.
 */
export function computeCropRect(
  elRect: { left: number; top: number; width: number; height: number },
  viewport: { width: number; height: number },
  frame: { width: number; height: number },
  paddingPx = 16,
): PixelRect {
  const scaleX = viewport.width > 0 ? frame.width / viewport.width : 1
  const scaleY = viewport.height > 0 ? frame.height / viewport.height : 1

  const x = Math.max(0, Math.floor((elRect.left - paddingPx) * scaleX))
  const y = Math.max(0, Math.floor((elRect.top - paddingPx) * scaleY))
  const right = Math.min(frame.width, Math.ceil((elRect.left + elRect.width + paddingPx) * scaleX))
  const bottom = Math.min(
    frame.height,
    Math.ceil((elRect.top + elRect.height + paddingPx) * scaleY),
  )

  return {
    x,
    y,
    width: Math.max(1, right - x),
    height: Math.max(1, bottom - y),
  }
}

export function pickRecordingMimeType(preferred: 'webm' | 'mp4'): string {
  if (typeof MediaRecorder === 'undefined') return 'video/webm'
  const candidates =
    preferred === 'mp4'
      ? [
          'video/mp4;codecs=avc1.42E01E,mp4a.40.2',
          'video/mp4',
          'video/webm;codecs=vp9,opus',
          'video/webm',
        ]
      : [
          'video/webm;codecs=vp9,opus',
          'video/webm;codecs=vp9',
          'video/webm;codecs=vp8',
          'video/webm',
          'video/mp4',
        ]
  return candidates.find((mime) => MediaRecorder.isTypeSupported(mime)) ?? 'video/webm'
}

export function stripDataUrlPrefix(dataUrl: string): string {
  const base64Marker = ';base64,'
  const base64Idx = dataUrl.indexOf(base64Marker)
  if (base64Idx >= 0) return dataUrl.slice(base64Idx + base64Marker.length)
  const commaIdx = dataUrl.indexOf(',')
  return commaIdx >= 0 ? dataUrl.slice(commaIdx + 1) : dataUrl
}

export function blobToBase64(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => {
      const result = typeof reader.result === 'string' ? reader.result : ''
      resolve(stripDataUrlPrefix(result))
    }
    reader.onerror = () => reject(reader.error ?? new Error('Failed to encode blob'))
    reader.readAsDataURL(blob)
  })
}

export interface VideoRecorderHandle {
  stop: () => Promise<CapturedArtifact>
}

/**
 * Manages a single reusable tab-capture MediaStream for the dev Media Studio so
 * developers only approve the browser's "Share this tab" prompt once per session.
 */
export class DevCaptureSession {
  private stream: MediaStream | null = null
  private videoEl: HTMLVideoElement | null = null
  private withAudio = false

  async ensureStream(includeAudio: boolean): Promise<MediaStream> {
    if (this.stream && this.stream.active && this.withAudio === includeAudio) {
      const liveTrack = this.stream.getVideoTracks()[0]
      if (liveTrack && liveTrack.readyState === 'live') {
        return this.stream
      }
    }
    this.dispose()

    const constraints: DisplayMediaStreamOptions & {
      preferCurrentTab?: boolean
      selfBrowserSurface?: string
    } = {
      video: {
        frameRate: { ideal: 60, max: 60 },
      },
      audio: includeAudio,
      preferCurrentTab: true,
      selfBrowserSurface: 'include',
    }

    const stream = await navigator.mediaDevices.getDisplayMedia(constraints)
    const video = document.createElement('video')
    video.srcObject = stream
    video.muted = true
    video.playsInline = true
    await video.play()
    if (video.videoWidth === 0 || video.videoHeight === 0) {
      await new Promise<void>((resolve) => {
        video.onloadedmetadata = () => resolve()
      })
    }

    this.stream = stream
    this.videoEl = video
    this.withAudio = includeAudio
    return stream
  }

  private async tryCropTrack(element: HTMLElement | null): Promise<boolean> {
    const track = this.stream?.getVideoTracks()[0] as BrowserCaptureMediaStreamTrack | undefined
    const cropApi = (globalThis as unknown as { CropTarget?: CropTargetApi }).CropTarget
    if (!track?.cropTo || !cropApi?.fromElement) return false
    try {
      if (!element) {
        await track.cropTo(null)
        return true
      }
      const target = await cropApi.fromElement(element)
      await track.cropTo(target)
      return true
    } catch {
      return false
    }
  }

  async captureScreenshot(element: HTMLElement | null, paddingPx = 16): Promise<CapturedArtifact> {
    await this.ensureStream(false)
    // Reset any prior Region Capture crop so we can apply exact padding via canvas
    await this.tryCropTrack(null)
    // Wait two animation frames for the overlay to hide and video frame to update
    await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))

    const video = this.videoEl
    if (!video || video.videoWidth === 0 || video.videoHeight === 0) {
      throw new Error('Capture stream has no video frames yet')
    }

    const crop: PixelRect = element
      ? computeCropRect(
          element.getBoundingClientRect(),
          { width: window.innerWidth, height: window.innerHeight },
          { width: video.videoWidth, height: video.videoHeight },
          paddingPx,
        )
      : { x: 0, y: 0, width: video.videoWidth, height: video.videoHeight }

    const canvas = document.createElement('canvas')
    canvas.width = crop.width
    canvas.height = crop.height
    const ctx = canvas.getContext('2d')
    if (!ctx) throw new Error('Unable to create 2D canvas context')
    ctx.drawImage(video, crop.x, crop.y, crop.width, crop.height, 0, 0, crop.width, crop.height)

    const blob = await new Promise<Blob>((resolve, reject) => {
      canvas.toBlob(
        (b) => (b ? resolve(b) : reject(new Error('Failed to encode screenshot PNG'))),
        'image/png',
      )
    })

    return {
      kind: 'image',
      blob,
      previewUrl: URL.createObjectURL(blob),
      mimeType: 'image/png',
      width: crop.width,
      height: crop.height,
    }
  }

  async startVideoRecording(options: {
    element: HTMLElement | null
    paddingPx?: number
    format: 'webm' | 'mp4'
    includeAudio: boolean
    fps?: number
  }): Promise<VideoRecorderHandle> {
    const stream = await this.ensureStream(options.includeAudio)
    const video = this.videoEl
    if (!video) throw new Error('Capture stream not initialized')

    const mimeType = pickRecordingMimeType(options.format)
    const fps = options.fps ?? 30
    const startedAt = performance.now()

    // Prefer native Region Capture when cropping to an element with zero padding;
    // otherwise use a cropped canvas stream so padding is preserved cleanly.
    let recordStream: MediaStream
    let rafId = 0
    let croppedCanvas: HTMLCanvasElement | null = null
    let outWidth = video.videoWidth
    let outHeight = video.videoHeight

    const usedNativeCrop =
      options.element && (options.paddingPx ?? 0) === 0
        ? await this.tryCropTrack(options.element)
        : false

    if (options.element && !usedNativeCrop) {
      await this.tryCropTrack(null)
      const rect = computeCropRect(
        options.element.getBoundingClientRect(),
        { width: window.innerWidth, height: window.innerHeight },
        { width: video.videoWidth, height: video.videoHeight },
        options.paddingPx ?? 12,
      )
      // Ensure even dimensions for H.264 / VP9 encoders
      outWidth = rect.width % 2 === 0 ? rect.width : rect.width - 1
      outHeight = rect.height % 2 === 0 ? rect.height : rect.height - 1
      croppedCanvas = document.createElement('canvas')
      croppedCanvas.width = Math.max(2, outWidth)
      croppedCanvas.height = Math.max(2, outHeight)
      const ctx = croppedCanvas.getContext('2d')
      if (!ctx) throw new Error('Unable to create 2D canvas context for video crop')

      const drawFrame = () => {
        ctx.drawImage(
          video,
          rect.x,
          rect.y,
          croppedCanvas!.width,
          croppedCanvas!.height,
          0,
          0,
          croppedCanvas!.width,
          croppedCanvas!.height,
        )
        rafId = requestAnimationFrame(drawFrame)
      }
      drawFrame()

      const canvasStream = croppedCanvas.captureStream(fps)
      if (options.includeAudio) {
        for (const audioTrack of stream.getAudioTracks()) {
          canvasStream.addTrack(audioTrack)
        }
      }
      recordStream = canvasStream
    } else {
      if (!options.element) await this.tryCropTrack(null)
      recordStream = stream
    }

    const chunks: Blob[] = []
    const recorder = new MediaRecorder(recordStream, {
      mimeType,
      videoBitsPerSecond: 3_000_000,
    })
    recorder.ondataavailable = (e) => {
      if (e.data.size > 0) chunks.push(e.data)
    }

    const stopped = new Promise<CapturedArtifact>((resolve, reject) => {
      recorder.onerror = () => reject(new Error('MediaRecorder error during capture'))
      recorder.onstop = () => {
        if (rafId) cancelAnimationFrame(rafId)
        const blob = new Blob(chunks, { type: mimeType })
        resolve({
          kind: 'video',
          blob,
          previewUrl: URL.createObjectURL(blob),
          mimeType,
          width: outWidth,
          height: outHeight,
          durationMs: Math.round(performance.now() - startedAt),
        })
      }
    })

    recorder.start(250)

    return {
      stop: async () => {
        if (recorder.state !== 'inactive') {
          recorder.stop()
        }
        const artifact = await stopped
        await this.tryCropTrack(null)
        return artifact
      },
    }
  }

  dispose(): void {
    if (this.stream) {
      for (const track of this.stream.getTracks()) track.stop()
      this.stream = null
    }
    if (this.videoEl) {
      this.videoEl.srcObject = null
      this.videoEl = null
    }
  }
}
