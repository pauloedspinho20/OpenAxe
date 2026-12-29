/** Every capture that could go on a block, wherever it comes from, in one ranked list. */
import type { BlockKind } from '../engine/blocks/Block'
import { FACTORY_PACK, type FactoryPackModel } from '../factory/factoryPack'
import type { Tone3000LibraryEntry } from '../tone3000/library'
import type { Tone } from '../tone3000/types'
import {
  MIN_MATCH_SCORE,
  accountToneMatches,
  compatibleGearsFor,
  entryFits,
  entrySearchableText,
  scoreTextMatch,
  toneSearchableText,
} from './assetResolver'

/** Nearest first: this device, the starter rig, the user's own TONE3000 lists, the catalog. */
export type CaptureSource = 'library' | 'starter' | 'account' | 'tone3000'

export interface CaptureCandidate {
  id: string
  source: CaptureSource
  name: string
  creator: string
  license: string | null
  imageUrl: string | null
  url: string | null
  /** It names the gear asked for. TONE3000 can still return others, and a library has many. */
  matches: boolean
  /** Null for a file the user added themself. */
  toneId: number | null
  /** The downloaded file, for one in the library. */
  entry?: Tone3000LibraryEntry
  tone?: Tone
  factory?: FactoryPackModel
}

const SOURCE_ORDER: Record<CaptureSource, number> = {
  library: 0,
  starter: 1,
  account: 2,
  tone3000: 3,
}

export interface CaptureSources {
  library: readonly Tone3000LibraryEntry[]
  /** The user's own TONE3000 lists. */
  account?: readonly Tone[] | undefined
  /** What a search of the catalog found. */
  tones?: readonly Tone[] | undefined
  /** The library entry on the block now. */
  usedId?: string | undefined
}

/**
 * The captures for a block, best first: those that name the gear asked for, what the user has
 * before what they don't, then what else TONE3000 found, then the rest of the library. A tone is
 * listed once, in its nearest source.
 */
export function rankCaptures(
  kind: BlockKind,
  query: string,
  { library, account = [], tones = [], usedId }: CaptureSources,
): CaptureCandidate[] {
  const byId = new Map<string, CaptureCandidate & { score: number }>()
  const add = (candidate: Omit<CaptureCandidate, 'matches'>, text: string) => {
    if (byId.has(candidate.id)) return
    const score = scoreTextMatch(query, text)
    byId.set(candidate.id, { ...candidate, score, matches: score >= MIN_MATCH_SCORE })
  }

  // A tone with several files downloaded stands for the one in use, or the newest.
  const entries = library
    .filter((entry) => entryFits(entry, kind))
    .toSorted((a, b) => Number(b.id === usedId) - Number(a.id === usedId))
  for (const entry of entries) {
    add(
      {
        id: entry.tone ? `tone:${entry.tone.id}` : entry.id,
        source: 'library',
        name: entry.toneTitle ?? entry.name,
        creator: entry.creator,
        license: entry.tone?.license ?? null,
        imageUrl: entry.imageUrl,
        url: entry.tone?.url ?? null,
        toneId: entry.tone?.id ?? null,
        entry,
      },
      entrySearchableText(entry),
    )
  }
  for (const factory of FACTORY_PACK.models) {
    if (!compatibleGearsFor(kind).has(factory.gear)) continue
    const text = `${factory.name} ${factory.creator}`
    if (scoreTextMatch(query, text) < MIN_MATCH_SCORE) continue
    const tone = [...account, ...tones].find((t) => t.id === factory.toneId)
    add(
      {
        id: `tone:${factory.toneId}`,
        source: 'starter',
        name: factory.name,
        creator: factory.creator,
        license: factory.license,
        imageUrl: tone?.images?.[0] ?? null,
        url: tone?.url ?? null,
        toneId: factory.toneId,
        factory,
        ...(tone && { tone }),
      },
      text,
    )
  }
  const addTone = (tone: Tone, source: CaptureSource) =>
    add(
      {
        id: `tone:${tone.id}`,
        source,
        name: tone.title,
        creator: tone.user.username,
        license: tone.license,
        imageUrl: tone.images?.[0] ?? null,
        url: tone.url,
        toneId: tone.id,
        tone,
      },
      toneSearchableText(tone),
    )
  for (const tone of account) if (accountToneMatches(tone, kind, query)) addTone(tone, 'account')
  for (const tone of tones) addTone(tone, 'tone3000')

  const group = (c: CaptureCandidate) => (c.matches ? 0 : c.source === 'library' ? 2 : 1)
  // Sorting is stable, so what ties keeps TONE3000's own order.
  return [...byId.values()]
    .toSorted(
      (a, b) =>
        group(a) - group(b) ||
        SOURCE_ORDER[a.source] - SOURCE_ORDER[b.source] ||
        (a.matches ? b.score - a.score : 0),
    )
    .map(({ score: _, ...candidate }) => candidate)
}

/** What Get captures downloads for a block: the first that isn't in the library already. */
export const bestDownload = (
  candidates: readonly CaptureCandidate[],
): CaptureCandidate | undefined => candidates.find((c) => c.source !== 'library')
