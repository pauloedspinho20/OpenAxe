import { describe, expect, it } from 'vitest'
import {
  androidApk,
  assetArtifact,
  assetDescription,
  assetOs,
  checksumsUrl,
  detectOs,
  detectTarget,
  downloadMatrix,
  formatBytes,
  formatDate,
  sortReleases,
  versionOf,
  type ReleaseRecord,
} from './releases'

const R2 = 'https://pub-x.r2.dev/v0.19.0'

function release(tag: string, assets: string[] = [], published_at = '2026-01-01T00:00:00Z') {
  return {
    tag_name: tag,
    name: tag,
    published_at,
    html_url: `https://github.com/o/r/releases/tag/${tag}`,
    assets: assets.map((name) => ({
      name,
      size: 18_496_538,
      browser_download_url: `${R2}/${name}`,
    })),
  } satisfies ReleaseRecord
}

describe('sortReleases', () => {
  it('orders by semver, not by string or date', () => {
    const sorted = sortReleases([
      release('v0.9.0', [], '2026-12-01T00:00:00Z'),
      release('v0.19.0', [], '2026-01-01T00:00:00Z'),
      release('v0.10.2'),
    ])
    expect(sorted.map((r) => r.tag_name)).toEqual(['v0.19.0', 'v0.10.2', 'v0.9.0'])
  })

  it('puts semver tags before others, and orders the rest by date', () => {
    const sorted = sortReleases([
      release('nightly-a', [], '2026-01-01T00:00:00Z'),
      release('v1.0.0'),
      release('nightly-b', [], '2026-02-01T00:00:00Z'),
    ])
    expect(sorted.map((r) => r.tag_name)).toEqual(['v1.0.0', 'nightly-b', 'nightly-a'])
  })

  it('does not mutate its input', () => {
    const input = [release('v0.1.0'), release('v0.2.0')]
    sortReleases(input)
    expect(input[0]!.tag_name).toBe('v0.1.0')
  })
})

describe('asset classification', () => {
  it.each([
    ['openaxe-desktop-0.19.0.dmg', 'mac', 'desktop', 'macOS app'],
    ['openaxe-desktop-0.19.0.zip', 'win', 'desktop', 'Windows app'],
    ['openaxe-desktop-0.19.0.deb', 'linux', 'desktop', 'Linux app'],
    ['openaxe-plugin-bundles-macos-v0.19.0.zip', 'mac', 'plugin', 'VST3 · CLAP · AU'],
    ['openaxe-plugin-bundles-windows-v0.19.0.zip', 'win', 'plugin', 'VST3 · CLAP'],
    ['openaxe-plugin-bundles-ubuntu-v0.19.0.tar.gz', 'linux', 'plugin', 'VST3 · CLAP'],
  ])('%s → %s %s', (name, os, artifact, description) => {
    expect(assetOs(name)).toBe(os)
    expect(assetArtifact(name)).toBe(artifact)
    expect(assetDescription(name)).toBe(description)
  })

  it('leaves files it cannot place without an OS', () => {
    expect(assetOs('sha256sums.txt')).toBeNull()
  })
})

describe('downloadMatrix', () => {
  it('groups files by OS and artifact, with every slot present', () => {
    const m = downloadMatrix(
      release('v0.19.0', [
        'openaxe-desktop-0.19.0.dmg',
        'openaxe-plugin-bundles-macos-v0.19.0.zip',
        'openaxe-desktop-0.19.0.deb',
        'sha256sums.txt',
      ]),
    )
    expect(m.mac.desktop.map((d) => d.format)).toEqual(['.dmg'])
    expect(m.mac.plugin.map((d) => d.format)).toEqual(['.zip'])
    expect(m.linux.desktop[0]!.size).toBe('17.6 MB')
    expect(m.linux.plugin).toEqual([])
    expect(m.win).toEqual({ desktop: [], plugin: [] })
  })
})

describe('mirror', () => {
  it('carries the GitHub copy of a file, and is absent without one', () => {
    const r: ReleaseRecord = release('v0.19.0', ['openaxe-desktop-0.19.0.dmg'])
    expect(downloadMatrix(r).mac.desktop[0]!.mirror).toBeUndefined()
    r.assets[0]!.mirror_url = 'https://github.com/o/r/releases/download/v0.19.0/a.dmg'
    expect(downloadMatrix(r).mac.desktop[0]!.mirror).toBe(r.assets[0]!.mirror_url)
  })
})

describe('androidApk', () => {
  it('finds the APK, which belongs to no desktop OS', () => {
    const r = release('v0.24.0', ['openaxe-desktop-0.24.0.dmg', 'openaxe-android-0.24.0.apk'])
    expect(androidApk(r)).toMatchObject({ format: '.apk', description: 'Android app' })
    expect(downloadMatrix(r).linux).toEqual({ desktop: [], plugin: [] })
  })

  it('is null in a release without one', () => {
    expect(androidApk(release('v0.19.0', ['a.dmg']))).toBeNull()
  })
})

describe('checksumsUrl', () => {
  it('points at sha256sums.txt next to R2 files', () => {
    expect(checksumsUrl(release('v0.19.0', ['a.dmg']))).toBe(`${R2}/sha256sums.txt`)
  })

  it('works on any download host, and uses the release page for files on GitHub', () => {
    const at = (base: string) => ({
      ...release('v0.19.0'),
      assets: [{ name: 'a.dmg', size: 1, browser_download_url: `${base}/v0.19.0/a.dmg` }],
    })
    expect(checksumsUrl(at('https://downloads.example.com'))).toBe(
      'https://downloads.example.com/v0.19.0/sha256sums.txt',
    )
    const github = at('https://github.com/o/r/releases/download')
    expect(checksumsUrl(github)).toBe(github.html_url)
  })

  it('falls back to the release page', () => {
    const r = { ...release('v0.1.0'), assets: [] }
    expect(checksumsUrl(r)).toBe(r.html_url)
  })
})

describe('detectOs', () => {
  it.each([
    ['Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15', 'mac'],
    ['Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36', 'win'],
    ['Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36', 'linux'],
    ['Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 Mobile', null],
    ['Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X)', null],
    ['Mozilla/5.0 (iPad; CPU OS 17_0 like Mac OS X)', null],
  ])('%s', (ua, os) => {
    expect(detectOs(ua)).toBe(os)
  })
})

describe('detectTarget', () => {
  it.each([
    ['Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 Mobile', 'android'],
    ['Mozilla/5.0 (Linux; Android 13; SM-X700) AppleWebKit/537.36', 'android'],
    ['Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36', 'linux'],
    ['Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X)', null],
  ])('%s', (ua, target) => {
    expect(detectTarget(ua)).toBe(target)
  })
})

describe('formatting', () => {
  it('formats sizes and dates the same everywhere', () => {
    expect(formatBytes(0)).toBe('')
    expect(formatBytes(2_954_021)).toBe('2.8 MB')
    expect(formatBytes(500_000)).toBe('488 KB')
    expect(formatDate('2026-12-16T23:30:00Z')).toBe('16 Dec 2026')
    expect(versionOf({ tag_name: 'v0.19.0' })).toBe('0.19.0')
  })
})
