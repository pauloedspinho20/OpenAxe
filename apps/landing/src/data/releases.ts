/**
 * The release manifest as the pages use it, read once at build time.
 * `prebuild` refreshes src/generated/releases.json from GitHub and falls back
 * to the committed snapshot offline.
 */
import manifest from '../generated/releases.json'
import { sortReleases, versionOf, type ReleaseManifest, type ReleaseRecord } from '../lib/releases'
import { VERSION } from './site'

export const RELEASES: readonly ReleaseRecord[] = sortReleases(
  (manifest as ReleaseManifest).releases,
)

/** The newest published release, if the manifest has any. */
export const LATEST: ReleaseRecord | undefined = RELEASES[0]

/** The version visitors can download; the source version when there's no release yet. */
export const LATEST_VERSION: string = LATEST ? versionOf(LATEST) : VERSION

export const RELEASES_URL = `https://github.com/${(manifest as ReleaseManifest).repo ?? 'pauloedspinho20/OpenAxe'}/releases`
