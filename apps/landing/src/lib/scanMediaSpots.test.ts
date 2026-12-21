import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { describe, expect, it } from 'vitest'

interface ScannedLandingSpot {
  id: string
  section: string
  file: string
  imageExists: boolean
  supportsVideo: boolean
}

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../..')
const scannerUrl = pathToFileURL(
  path.join(repoRoot, 'apps/landing/scripts/scan-media-spots.mjs'),
).href

describe('scanMediaSpots landingSpots', () => {
  it('discovers homepage, feature, and blog media spots outside docs', async () => {
    const mod = (await import(scannerUrl)) as {
      scanMediaSpots: (root: string) => Promise<{ landingSpots: ScannedLandingSpot[] }>
    }
    const report = await mod.scanMediaSpots(repoRoot)
    const ids = report.landingSpots.map((s) => s.id)

    // Homepage sections
    expect(ids).toContain('home-hero')
    expect(ids).toContain('home-capture')
    expect(ids).toContain('home-room-rig')
    expect(ids).toContain('home-room-theory')
    expect(ids).toContain('home-room-tabs')
    expect(ids).toContain('home-room-player')
    expect(ids).toContain('home-room-visuals')
    expect(ids).toContain('home-room-capture')

    // Feature pages & blog posts
    expect(report.landingSpots.some((s) => s.section === 'features')).toBe(true)
    expect(report.landingSpots.some((s) => s.section === 'blog')).toBe(true)

    const hero = report.landingSpots.find((s) => s.id === 'home-hero')
    expect(hero?.imageExists).toBe(true)
    expect(hero?.supportsVideo).toBe(true)
    expect(hero?.file).toBe('apps/landing/src/components/home/Hero.astro')
  })
})
