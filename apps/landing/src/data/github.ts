/**
 * The repo's GitHub figures, contributors and epics, read once at build time.
 * `scripts/fetch-github.mjs` refreshes src/generated/github.json in `prebuild`
 * and keeps the committed snapshot when GitHub can't be reached.
 */
import snapshot from '../generated/github.json'
import { groupRoadmap, type Contributor, type GitHubSnapshot, type RepoStats } from '../lib/github'
import { GITHUB_URL } from './site'

const data = snapshot as GitHubSnapshot

export const GITHUB_STATS: RepoStats = data.stats

/** Humans only, most contributions first. */
export const CONTRIBUTORS: readonly Contributor[] = data.contributors

/** When the snapshot was taken (ISO string). */
export const GITHUB_DATA_DATE: string = data.generated_at

/** In progress / planned / shipped in the 12 months before the snapshot. */
export const ROADMAP = groupRoadmap(data.epics, new Date(data.generated_at))

export const DISCUSSIONS_URL = `${GITHUB_URL}/discussions`
export const CONTRIBUTORS_URL = `${GITHUB_URL}/graphs/contributors`
export const STARGAZERS_URL = `${GITHUB_URL}/stargazers`
export const EPICS_URL = `${GITHUB_URL}/issues?q=label%3Aepic`
