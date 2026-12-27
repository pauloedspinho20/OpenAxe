import { existsSync, statSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { MEDIA_MANIFEST, findShotById, shotsByGroup } from './mediaManifest'

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../..')

describe('mediaManifest', () => {
  it('has unique shot IDs and valid file paths', () => {
    const ids = new Set<string>()
    for (const shot of MEDIA_MANIFEST.shots) {
      expect(ids.has(shot.id)).toBe(false)
      ids.add(shot.id)
      expect(shot.file).toMatch(/^apps\/landing\/src\/assets\/screenshots\/[a-z0-9-]+\.webp$/)
      expect(shot.alt.trim().length).toBeGreaterThan(5)
      expect(shot.spots.length).toBeGreaterThan(0)
    }
  })

  it('points every spot reference to an existing file in apps/landing', () => {
    for (const shot of MEDIA_MANIFEST.shots) {
      for (const spot of shot.spots) {
        const abs = path.join(repoRoot, spot.file)
        expect(existsSync(abs), `Missing spot file ${spot.file} referenced by ${shot.id}`).toBe(
          true,
        )
      }
    }
  })

  it('has an app screen for every device mockup, small enough to ship', () => {
    const mockups = shotsByGroup('devices')
    expect(mockups.length).toBeGreaterThan(0)
    for (const { id, file, device } of mockups) {
      expect(device?.length, id).toBeGreaterThan(0)
      for (const { screen } of device ?? [])
        expect(
          existsSync(path.join(repoRoot, 'apps/landing/src/assets/devices', `${screen}.webp`)),
          `${id} needs ${screen}.webp`,
        ).toBe(true)
      expect(statSync(path.join(repoRoot, file)).size, id).toBeLessThanOrEqual(250 * 1024)
    }
  })

  it('exposes lookup helpers', () => {
    expect(findShotById('hero-rig')?.view).toBe('rig')
    expect(shotsByGroup('effects').length).toBe(12)
  })
})
