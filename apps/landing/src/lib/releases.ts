/**
 * Release data for the download picker and the release list: sorting, asset
 * classification and labels. Pure functions over the build-time manifest
 * (src/generated/releases.json, refreshed by `prebuild` and rebuilt by
 * release.yml after every release), so nothing here runs a network request.
 */

export type Os = 'mac' | 'win' | 'linux'
export type Artifact = 'desktop' | 'plugin'
/** What the download picker offers: the desktop systems, and Android (one app, no plugin). */
export type DownloadTarget = Os | 'android'

export interface ReleaseAsset {
  name: string
  size: number
  browser_download_url: string
  /** The same file on the GitHub release, when the main link is on another host. */
  mirror_url?: string
}

export interface ReleaseRecord {
  tag_name: string
  name: string
  published_at: string
  html_url: string
  body?: string
  prerelease?: boolean
  assets: ReleaseAsset[]
}

export interface ReleaseManifest {
  repo?: string
  releases: ReleaseRecord[]
}

export const OS_LABEL: Readonly<Record<Os, string>> = {
  mac: 'macOS',
  win: 'Windows',
  linux: 'Linux',
}

export const OS_ORDER: readonly Os[] = ['mac', 'win', 'linux']

export const TARGET_LABEL: Readonly<Record<DownloadTarget, string>> = {
  ...OS_LABEL,
  android: 'Android',
}

export const TARGET_ORDER: readonly DownloadTarget[] = [...OS_ORDER, 'android']

function parseSemver(tag: string): [number, number, number] | null {
  const m = tag.match(/(\d+)\.(\d+)\.(\d+)/)
  return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : null
}

/** Newest first: by semver, then by publish date for tags that aren't semver. */
export function compareReleasesDesc(a: ReleaseRecord, b: ReleaseRecord): number {
  const va = parseSemver(a.tag_name)
  const vb = parseSemver(b.tag_name)
  if (va && vb) {
    for (let i = 0; i < 3; i += 1) {
      if (va[i] !== vb[i]) return vb[i]! - va[i]!
    }
  } else if (va || vb) {
    return va ? -1 : 1
  }
  return new Date(b.published_at || 0).getTime() - new Date(a.published_at || 0).getTime()
}

export function sortReleases(releases: readonly ReleaseRecord[]): ReleaseRecord[] {
  return [...releases].sort(compareReleasesDesc)
}

/** The tag without its leading `v`, e.g. `0.19.0`. */
export function versionOf(release: Pick<ReleaseRecord, 'tag_name'>): string {
  return release.tag_name.replace(/^v/i, '')
}

export function assetOs(name: string): Os | null {
  const n = name.toLowerCase()
  if (n.endsWith('.dmg') || n.includes('macos') || n.includes('darwin')) return 'mac'
  if (n.includes('windows') || n.endsWith('.msi') || (n.includes('desktop') && n.endsWith('.zip')))
    return 'win'
  if (n.endsWith('.deb') || n.includes('ubuntu') || n.includes('linux')) return 'linux'
  return null
}

export function assetArtifact(name: string): Artifact {
  return name.toLowerCase().includes('plugin') ? 'plugin' : 'desktop'
}

/** File format shown next to a download, e.g. `.dmg`. */
export function assetFormat(name: string): string {
  const n = name.toLowerCase()
  if (n.endsWith('.tar.gz')) return '.tar.gz'
  const dot = n.lastIndexOf('.')
  return dot >= 0 ? n.slice(dot) : ''
}

/** What the download contains, in a few words. */
export function assetDescription(name: string): string {
  const os = assetOs(name)
  if (assetArtifact(name) === 'plugin') {
    return os === 'mac' ? 'VST3 · CLAP · AU' : 'VST3 · CLAP'
  }
  return os ? `${OS_LABEL[os]} app` : name
}

export function formatBytes(bytes: number): string {
  if (!bytes) return ''
  const mb = bytes / (1024 * 1024)
  return mb >= 1 ? `${mb.toFixed(1)} MB` : `${Math.round(bytes / 1024)} KB`
}

/** ISO date as e.g. "16 Dec 2026", the same on the server and in every browser. */
export function formatDate(iso: string): string {
  const parsed = new Date(iso)
  if (Number.isNaN(parsed.getTime())) return iso
  return parsed.toLocaleDateString('en-GB', {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
    timeZone: 'UTC',
  })
}

const onGitHub = (url: string) => new URL(url).hostname === 'github.com'

/** The release's `sha256sums.txt`, next to its files on our download host; else the release page. */
export function checksumsUrl(release: ReleaseRecord): string {
  const hosted = release.assets.find((a) => !onGitHub(a.browser_download_url))
  if (hosted) return `${hosted.browser_download_url.replace(/\/[^/]+$/, '')}/sha256sums.txt`
  if (!onGitHub(release.html_url)) return `${release.html_url.replace(/\/$/, '')}/sha256sums.txt`
  return release.html_url
}

export interface Download {
  name: string
  url: string
  /** The same file on GitHub, for networks that can't reach `url`. */
  mirror?: string
  size: string
  format: string
  description: string
}

function toDownload(asset: ReleaseAsset): Download {
  return {
    name: asset.name,
    url: asset.browser_download_url,
    mirror: asset.mirror_url,
    size: formatBytes(asset.size),
    format: assetFormat(asset.name),
    description: assetDescription(asset.name),
  }
}

/** A release's files grouped by OS and artifact, every slot present (empty when none). */
export type DownloadMatrix = Record<Os, Record<Artifact, Download[]>>

export function downloadMatrix(release: ReleaseRecord): DownloadMatrix {
  const matrix: DownloadMatrix = {
    mac: { desktop: [], plugin: [] },
    win: { desktop: [], plugin: [] },
    linux: { desktop: [], plugin: [] },
  }
  for (const asset of release.assets) {
    const os = assetOs(asset.name)
    if (os) matrix[os][assetArtifact(asset.name)].push(toDownload(asset))
  }
  return matrix
}

/** The Android app, in releases that have it. */
export function androidApk(release: ReleaseRecord): Download | null {
  const apk = release.assets.find((asset) => asset.name.toLowerCase().endsWith('.apk'))
  return apk ? { ...toDownload(apk), description: 'Android app' } : null
}

/** The visitor's OS from a user-agent string; `null` for phones, tablets and the unknown. */
export function detectOs(userAgent: string): Os | null {
  const ua = userAgent.toLowerCase()
  if (/android|iphone|ipad|ipod|mobile/.test(ua)) return null
  if (ua.includes('windows')) return 'win'
  if (ua.includes('mac os') || ua.includes('macintosh')) return 'mac'
  if (ua.includes('linux') || ua.includes('x11')) return 'linux'
  return null
}

/** Like `detectOs`, but knows Android too; `null` for iPhones, iPads and the unknown. */
export function detectTarget(userAgent: string): DownloadTarget | null {
  return /android/i.test(userAgent) ? 'android' : detectOs(userAgent)
}
