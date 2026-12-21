export interface MediaSpotRef {
  file: string
  kind: 'markdown' | 'frontmatter' | 'astro-import' | 'data'
  section?: string
}

export interface MediaShotItem {
  id: string
  file: string
  mediaType: 'image' | 'video'
  scope: 'page' | 'component' | 'modal'
  view: string
  group: string
  selector?: string
  padding?: number
  alt: string
  spots: MediaSpotRef[]
  exists: boolean
  sizeBytes: number
  discoveredRefs: string[]
}

export interface MediaVideoItem {
  file: string
  publicUrl: string
  sizeBytes: number
  discoveredRefs: string[]
}

export interface DocPageSection {
  heading: string
  media: string[]
}

export interface DocPageEntry {
  file: string
  title: string
  category: string
  totalMedia: number
  sections: DocPageSection[]
}

export interface UnillustratedPage {
  file: string
  title: string
  category: string
}

export type LandingSpotSection = 'home' | 'features' | 'blog'

export type LandingSpotKind =
  'home-astro' | 'home-room' | 'feature-frontmatter' | 'blog-frontmatter'

export interface LandingSpotItem {
  id: string
  section: LandingSpotSection
  sectionLabel: string
  title: string
  subtitle: string
  file: string
  kind: LandingSpotKind
  roomId?: string
  shotId: string | null
  imageFile: string | null
  imageExists: boolean
  imageSizeBytes: number
  videoUrl: string | null
  alt: string
  recommendedFileName: string
  supportsVideo: boolean
  sharedRefs: string[]
}

export interface MediaSpotsReport {
  generatedAt: string
  shots: MediaShotItem[]
  landingSpots: LandingSpotItem[]
  videos: MediaVideoItem[]
  docPages: DocPageEntry[]
  unillustratedPages: UnillustratedPage[]
  summary: {
    totalShots: number
    existingShots: number
    missingShots: number
    landingSpotsCount: number
    totalVideos: number
    unillustratedCount: number
    illustratedSections: number
    totalSections: number
  }
}

export interface CaptureTarget {
  mode: 'viewport' | 'element'
  label: string
  selector?: string
  element: HTMLElement | null
}

export interface CapturedArtifact {
  kind: 'image' | 'video'
  blob: Blob
  previewUrl: string
  mimeType: string
  width: number
  height: number
  durationMs?: number
}
