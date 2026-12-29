/** Every capture that could go on a block, wherever it comes from, in one ranked list. */
import type { BlockKind } from '../engine/blocks/Block'
import { FACTORY_PACK, type FactoryPackModel } from '../factory/factoryPack'
import type { Tone3000LibraryEntry } from '../tone3000/library'
import type { Tone } from '../tone3000/types'
import {
  MIN_MATCH_SCORE,
  compatibleGearsFor,
  entrySearchableText,
  scoreTextMatch,
} from './assetResolver'

export type CaptureSource = 'library' | 'starter' | 'tone3000'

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

const SOURCE_ORDER: Record<CaptureSource, number> = { library: 0, starter: 1, tone3000: 2 }

function fits(entry: Tone3000LibraryEntry, kind: BlockKind): boolean {
  if (kind === 'cab' || entry.kind === 'ir') return kind === 'cab' && entry.kind === 'ir'
  const gear = entry.tone?.gear
  return !gear || compatibleGearsFor(kind).has(gear)
}

/**
 * The captures for a block, best first: those that name the gear asked for, then what else
 * TONE3000 found, then the rest of the library. A tone is listed once, in its nearest source.
 */
export function rankCaptures(
  kind: BlockKind,
  query: string,
  library: readonly Tone3000LibraryEntry[],
  tones: readonly Tone[] = [],
  usedId?: string,
): CaptureCandidate[] {
  const byId = new Map<string, CaptureCandidate & { score: number }>()
  const add = (candidate: Omit<CaptureCandidate, 'matches'>, text: string) => {
    if (byId.has(candidate.id)) return
    const score = scoreTextMatch(query, text)
    byId.set(candidate.id, { ...candidate, score, matches: score >= MIN_MATCH_SCORE })
  }

  // A tone with several files downloaded stands for the one in use, or the newest.
  const entries = library
    .filter((entry) => fits(entry, kind))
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
    const tone = tones.find((t) => t.id === factory.toneId)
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
  for (const tone of tones) {
    add(
      {
        id: `tone:${tone.id}`,
        source: 'tone3000',
        name: tone.title,
        creator: tone.user.username,
        license: tone.license,
        imageUrl: tone.images?.[0] ?? null,
        url: tone.url,
        toneId: tone.id,
        tone,
      },
      [tone.title, ...(tone.makes ?? []), ...(tone.tags ?? [])]
        .map((part) => (typeof part === 'string' ? part : part.name))
        .join(' '),
    )
  }

  const group = (c: CaptureCandidate) => (c.matches ? 0 : c.source === 'library' ? 2 : 1)
  // Sorting is stable, so what ties keeps TONE3000's own order.
  return [...byId.values()]
    .toSorted(
      (a, b) =>
        group(a) - group(b) ||
        (a.matches ? b.score - a.score : 0) ||
        SOURCE_ORDER[a.source] - SOURCE_ORDER[b.source],
    )
    .map(({ score: _, ...candidate }) => candidate)
}

/** What Get captures downloads for a block: the first that isn't in the library already. */
export const bestDownload = (
  candidates: readonly CaptureCandidate[],
): CaptureCandidate | undefined => candidates.find((c) => c.source !== 'library')
