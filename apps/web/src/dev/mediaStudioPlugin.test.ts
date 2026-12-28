import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import {
  applyMediaToBlogFrontmatter,
  applyMediaToFeatureFrontmatter,
  applyMediaToHomeAstro,
  applyMediaToRoomsTs,
  loadSharp,
} from './mediaStudioPlugin'

const REPO_ROOT = '/repo'

describe('applyMediaToHomeAstro', () => {
  const heroPath = path.join(REPO_ROOT, 'apps/landing/src/components/home/Hero.astro')
  const sampleHero = `---
import { Picture } from 'astro:assets'
import rig from '../../assets/screenshots/hero-rig.webp'
import DemoVideo from '../DemoVideo.astro'

const SECTION_VIDEO: string | undefined = undefined
---
<Picture src={rig} alt="Old alt" />
`

  it('replaces the screenshot import and Picture alt text', () => {
    const next = applyMediaToHomeAstro(sampleHero, heroPath, {
      mediaType: 'image',
      absAsset: path.join(REPO_ROOT, 'apps/landing/src/assets/screenshots/home-hero.webp'),
      alt: 'New Hero "Rig" view',
    })
    expect(next).toContain("import rig from '../../assets/screenshots/home-hero.webp'")
    expect(next).toContain('alt="New Hero &quot;Rig&quot; view"')
  })

  it('sets and clears SECTION_VIDEO', () => {
    const withVideo = applyMediaToHomeAstro(sampleHero, heroPath, {
      mediaType: 'video',
      videoUrl: '/media/home-hero.webm',
    })
    expect(withVideo).toContain("const SECTION_VIDEO: string | undefined = '/media/home-hero.webm'")

    const cleared = applyMediaToHomeAstro(withVideo, heroPath, {
      mediaType: 'video',
      videoUrl: null,
    })
    expect(cleared).toContain('const SECTION_VIDEO: string | undefined = undefined')
  })
})

describe('applyMediaToRoomsTs', () => {
  const roomsPath = path.join(REPO_ROOT, 'apps/landing/src/data/rooms.ts')
  const sampleRooms = `import type { ImageMetadata } from 'astro'
import rig from '../assets/screenshots/hero-rig.webp'
import theory from '../assets/screenshots/feature-theory.webp'

export const ROOMS = [
  {
    id: 'rig',
    name: 'Rig',
    image: rig,
    alt: 'The RIG view',
  },
  {
    id: 'theory',
    name: 'Theory',
    image: theory,
    alt: 'The THEORY view',
  },
]
`

  it('updates a room image import in place when only used by that room', () => {
    const next = applyMediaToRoomsTs(sampleRooms, roomsPath, 'theory', {
      mediaType: 'image',
      absAsset: path.join(REPO_ROOT, 'apps/landing/src/assets/screenshots/home-room-theory.webp'),
      alt: "Theory's fretboard",
    })
    expect(next).toContain("import theory from '../assets/screenshots/home-room-theory.webp'")
    expect(next).toContain("alt: 'Theory\\'s fretboard'")
    expect(next).toContain("import rig from '../assets/screenshots/hero-rig.webp'")
  })

  it('adds, updates, and removes a room video without affecting other rooms', () => {
    const withVideo = applyMediaToRoomsTs(sampleRooms, roomsPath, 'rig', {
      mediaType: 'video',
      videoUrl: '/media/home-room-rig.webm',
    })
    expect(withVideo).toContain("image: rig,\n    video: '/media/home-room-rig.webm',")
    expect(withVideo).not.toContain('image: theory,\n    video:')

    const updatedVideo = applyMediaToRoomsTs(withVideo, roomsPath, 'rig', {
      mediaType: 'video',
      videoUrl: '/media/home-room-rig.mp4',
    })
    expect(updatedVideo).toContain("video: '/media/home-room-rig.mp4'")
    expect(updatedVideo).not.toContain('/media/home-room-rig.webm')

    const cleared = applyMediaToRoomsTs(updatedVideo, roomsPath, 'rig', {
      mediaType: 'video',
      videoUrl: null,
    })
    expect(cleared).not.toContain('video:')
  })
})

describe('applyMediaToFeatureFrontmatter', () => {
  const featurePath = path.join(REPO_ROOT, 'apps/landing/src/content/features/rig.md')
  const sampleFeature = `---
name: Rig
screenshot: ../../assets/screenshots/workflow-grid.webp
screenshotAlt: Old alt
---
Body text.
`

  it('updates screenshot and screenshotAlt', () => {
    const next = applyMediaToFeatureFrontmatter(sampleFeature, featurePath, {
      mediaType: 'image',
      absAsset: path.join(REPO_ROOT, 'apps/landing/src/assets/screenshots/feature-rig.webp'),
      alt: 'Updated Rig feature',
    })
    expect(next).toContain('screenshot: ../../assets/screenshots/feature-rig.webp')
    expect(next).toContain('screenshotAlt: Updated Rig feature')
  })

  it('adds and removes video frontmatter', () => {
    const withVideo = applyMediaToFeatureFrontmatter(sampleFeature, featurePath, {
      mediaType: 'video',
      videoUrl: '/media/feature-rig.webm',
    })
    expect(withVideo).toContain('video: /media/feature-rig.webm')

    const cleared = applyMediaToFeatureFrontmatter(withVideo, featurePath, {
      mediaType: 'video',
      videoUrl: null,
    })
    expect(cleared).not.toContain('video:')
  })
})

describe('applyMediaToBlogFrontmatter', () => {
  const blogPath = path.join(REPO_ROOT, 'apps/landing/src/content/blog/2026-12-19-meet-openaxe.md')
  const sampleBlog = `---
title: Meet OpenAxe
tags: [announcement]
cover: ../../assets/screenshots/hero-rig.webp
coverAlt: Old cover
---
Body.
`

  it('updates cover and coverAlt', () => {
    const next = applyMediaToBlogFrontmatter(sampleBlog, blogPath, {
      absAsset: path.join(REPO_ROOT, 'apps/landing/src/assets/screenshots/blog-meet.webp'),
      alt: 'New cover',
    })
    expect(next).toContain('cover: ../../assets/screenshots/blog-meet.webp')
    expect(next).toContain('coverAlt: New cover')
  })
})

describe('videoUrl validation (#799)', () => {
  const heroPath = path.join(REPO_ROOT, 'apps/landing/src/components/home/HeroSection.astro')
  const roomsPath = path.join(REPO_ROOT, 'apps/landing/src/data/rooms.ts')
  const sampleHero = `---\nconst SECTION_VIDEO: string | undefined = undefined\n---\n`
  const sampleRooms = `export const ROOMS = [\n  {\n    id: 'rig',\n    image: rig,\n  },\n]\n`

  it('rejects video URLs with quote/code injection or non-media paths', () => {
    for (const bad of [
      "'; process.exit(1); //",
      '/media/../evil.webm',
      '/media/clip.js',
      'https://evil.example/a.webm',
    ]) {
      expect(() =>
        applyMediaToHomeAstro(sampleHero, heroPath, { mediaType: 'video', videoUrl: bad }),
      ).toThrow(/Invalid video URL/)
      expect(() =>
        applyMediaToRoomsTs(sampleRooms, roomsPath, 'rig', { mediaType: 'video', videoUrl: bad }),
      ).toThrow(/Invalid video URL/)
    }
  })
})

describe('loadSharp', () => {
  it('resolves sharp from apps/landing regardless of internal entrypoint layout', async () => {
    const actualRepoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../..')
    const sharp = await loadSharp(actualRepoRoot)
    expect(typeof sharp).toBe('function')
  })
})
