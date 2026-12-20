import { existsSync } from 'node:fs'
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

  it('exposes lookup helpers', () => {
    expect(findShotById('hero-rig')?.view).toBe('rig')
    expect(shotsByGroup('effects').length).toBe(12)
  })
})
