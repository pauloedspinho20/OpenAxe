/**
 * Video sizes and recordable containers shared by the tab video export
 * (tabs/videoExport.ts) and the VISUALS recorder. Kept free of alphaTab so
 * importing it does not pull the score renderer into other bundles.
 */
export interface VideoSize {
  id: string
  label: string
  width: number
  height: number
}

export const VIDEO_SIZES: VideoSize[] = [
  { id: '1080p', label: '1920×1080 (HD landscape)', width: 1920, height: 1080 },
  { id: '720p', label: '1280×720 (720p landscape)', width: 1280, height: 720 },
  { id: '4k', label: '3840×2160 (4K landscape)', width: 3840, height: 2160 },
  { id: 'vertical', label: '1080×1920 (vertical: Shorts / Reels)', width: 1080, height: 1920 },
  { id: 'square', label: '1080×1080 (square)', width: 1080, height: 1080 },
]

export interface MimeHints {
  width?: number
  height?: number
  fps?: number
}

/**
 * Selects the lowest H.264/AVC High Profile level hex code (ITU-T H.264
 * Table A-1) whose macroblock-per-frame and macroblock-per-second budgets fit
 * `width × height` at `fps`.
 */
export function avcLevelHex(width: number, height: number, fps: number): string {
  const mbPerFrame = Math.ceil(width / 16) * Math.ceil(height / 16)
  const mbPerSec = mbPerFrame * Math.max(1, fps)
  if (mbPerFrame <= 8_192 && mbPerSec <= 245_760) return '28' // Level 4.0 (1080p@30)
  if (mbPerFrame <= 8_704 && mbPerSec <= 522_240) return '2a' // Level 4.2 (1080p@60)
  if (mbPerFrame <= 36_864 && mbPerSec <= 983_040) return '33' // Level 5.1 (1080p@120, 4K@30)
  if (mbPerFrame <= 36_864 && mbPerSec <= 2_073_600) return '34' // Level 5.2 (1080p@240, 4K@60)
  if (mbPerFrame <= 139_264 && mbPerSec <= 4_177_920) return '3c' // Level 6.0 (4K@120)
  return '3d' // Level 6.1 (4K@240)
}

/** The best container this browser can record, or null. */
export function pickMime(hints?: MimeHints): { mime: string; ext: 'mp4' | 'webm' } | null {
  if (typeof MediaRecorder === 'undefined') return null
  const level =
    hints?.width && hints?.height && hints?.fps
      ? avcLevelHex(hints.width, hints.height, hints.fps)
      : '28'
  const options: { mime: string; ext: 'mp4' | 'webm' }[] = [
    { mime: `video/mp4;codecs=avc1.6400${level},mp4a.40.2`, ext: 'mp4' },
    { mime: 'video/mp4;codecs=avc1,mp4a', ext: 'mp4' },
    { mime: 'video/mp4', ext: 'mp4' },
    { mime: 'video/webm;codecs=vp9,opus', ext: 'webm' },
    { mime: 'video/webm;codecs=vp8,opus', ext: 'webm' },
    { mime: 'video/webm', ext: 'webm' },
  ]
  return options.find((o) => MediaRecorder.isTypeSupported(o.mime)) ?? null
}
