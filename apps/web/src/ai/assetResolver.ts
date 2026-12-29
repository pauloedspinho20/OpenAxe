import type { BlockKind } from '../engine/blocks/Block'
import { NAM_MODEL_KINDS } from '../engine/blocks/blockRegistry'
import { FACTORY_PACK, type FactoryPackModel } from '../factory/factoryPack'
import { apiSearchTones } from '../tone3000/client'
import type { Tone3000LibraryEntry } from '../tone3000/library'
import type { Gear, Tone } from '../tone3000/types'

export type AssetResolutionSource = 'local' | 'factory-pack' | 'unmatched'

export interface ResolvedAssetMatch {
  source: AssetResolutionSource
  /** Populated when source === 'local' (cached asset id). */
  assetId?: string
  /** Display name of matched capture/IR or original query when unmatched. */
  name: string
  /** Normalized match confidence in [0, 1]. */
  score: number
  /** Original natural-language query from the blueprint. */
  query: string
  /** Compatible gear kinds for fallback browsing/searching. */
  gear: Gear
  /** Present when source === 'factory-pack' (not yet downloaded locally). */
  factoryModel?: FactoryPackModel
}

const STOP_WORDS = new Set([
  'the',
  'a',
  'an',
  'with',
  'and',
  'for',
  'of',
  'in',
  'on',
  'amp',
  'cab',
  'pedal',
  'capture',
  'model',
  'ir',
  'rig',
  'full',
  'pack',
  'tone',
  'sound',
])

/** Words that say what gear is for, not which gear it is. */
const DESCRIPTIVE_WORDS = new Set(['bass', 'guitar', 'preamp', 'pre', 'head', 'combo', 'cabinet'])

/** Makers. Sharing only the maker doesn't make two pieces of gear a match. */
const BRANDS = new Set([
  'aguilar',
  'ampeg',
  'ashdown',
  'bogner',
  'boogie',
  'boss',
  'darkglass',
  'diezel',
  'ehx',
  'engl',
  'evh',
  'fender',
  'friedman',
  'gallien',
  'hartke',
  'hiwatt',
  'ibanez',
  'krueger',
  'laney',
  'markbass',
  'marshall',
  'mesa',
  'mxr',
  'orange',
  'peavey',
  'soldano',
  'tech21',
  'vox',
])

/** Other names for the same gear, so "tubescreamer" matches "TS9". */
const SYNONYMS = new Map<string, readonly string[]>([
  ['tubescreamer', ['ts9', 'ts808', 'tube screamer']],
  ['ts9', ['ts808', 'tubescreamer', 'tube screamer']],
  ['ts808', ['ts9', 'tubescreamer', 'tube screamer']],
  ['5150', ['5150iii', '6505']],
  ['6505', ['5150', '5150iii']],
  ['jcm800', ['jcm 800', '2203']],
  ['sd1', ['sd 1']],
  ['ac30', ['ac 30']],
  ['v30', ['vintage 30']],
  ['metalzone', ['mt2', 'mt 2', 'metal zone']],
  ['mt2', ['mt 2', 'metalzone', 'metal zone']],
  ['heavymetal', ['hm2', 'hm 2', 'heavy metal']],
  ['hm2', ['hm 2', 'heavymetal', 'heavy metal']],
  ['bluesdriver', ['bd2', 'bd 2', 'blues driver']],
  ['bd2', ['bd 2', 'bluesdriver', 'blues driver']],
  ['bigmuff', ['big muff']],
  ['ds1', ['ds 1']],
  ['b7k', ['b 7k', 'b7k ultra']],
])

function words(text: string): string[] {
  const split = text
    .toLowerCase()
    .replace(/electro[\s-]*harmonix/g, 'ehx')
    .split(/[^a-z0-9]+/)
    .filter(Boolean)
  // "Dark Glass" and "Tech 21" are one maker's name written as two words.
  return split.flatMap((word, i) => {
    if (BRANDS.has(split[i - 1] + word)) return []
    return BRANDS.has(word + split[i + 1]) ? [word + split[i + 1]] : [word]
  })
}

function tokenize(text: string): string[] {
  return words(text).filter((t) => !STOP_WORDS.has(t) && !DESCRIPTIVE_WORDS.has(t))
}

/** A model number such as 5150 or JCM800, but not a cab size such as 4x12. */
const isModelNumber = (token: string): boolean =>
  token.length > 1 && /\d/.test(token) && !/^\d+x\d+$/.test(token)

/** How well a capture's text names the gear asked for, from 0 to 1. */
export function scoreTextMatch(query: string, candidateText: string): number {
  const text = ` ${words(candidateText).join(' ')} `
  const asked = words(query).join(' ')
  if (!asked) return 0
  if (text.includes(` ${asked} `)) return 1

  const tokens = tokenize(query)
  const brands = tokens.filter((t) => BRANDS.has(t))
  const models = tokens.filter((t) => !BRANDS.has(t))
  const names = (phrase: string) => text.includes(` ${phrase} `)
  if (models.length === 0) {
    if (!brands.some(names)) return 0
    // "Ampeg bass amp": any Ampeg will do, one that says bass is better.
    return words(query).some((w) => DESCRIPTIVE_WORDS.has(w) && names(w)) ? 0.85 : 0.8
  }

  const isNamed = (token: string) => names(token) || (SYNONYMS.get(token)?.some(names) ?? false)
  const hits = models.map(
    (token, i) =>
      isNamed(token) ||
      // "Tube Screamer" and "JCM 800" are one name written as two words.
      [models[i - 1] + token, token + models[i + 1]].some(
        (joined) => SYNONYMS.has(joined) && isNamed(joined),
      ),
  )
  const numbers = models.flatMap((token, i) => (isModelNumber(token) ? [hits[i]!] : []))
  if (numbers.length > 0 && !numbers.includes(true)) return 0

  let score = hits.filter(Boolean).length / models.length
  if (numbers.includes(true)) score = Math.max(score, 0.75)
  return brands.length > 0 && !brands.some(names) ? score * 0.9 : score
}

export function compatibleGearsFor(kind: BlockKind): ReadonlySet<Gear> {
  if (kind === 'cab') return new Set<Gear>(['cab'])
  if (kind === 'amp' || kind === 'amp-cab') return new Set<Gear>(['amp', 'amp-cab'])
  if (NAM_MODEL_KINDS.has(kind)) return new Set<Gear>([kind as Gear])
  return new Set<Gear>()
}

/** What a capture is of. Null for a model file the user added: nothing says if it is an amp. */
export function entryGear(entry: Tone3000LibraryEntry): Gear | null {
  if (entry.tone?.gear) return entry.tone.gear
  return entry.kind === 'ir' ? 'cab' : null
}

/** Whether a capture can go on a block. A model of unknown gear goes wherever a model does. */
export function entryFits(entry: Tone3000LibraryEntry, kind: BlockKind): boolean {
  if ((entry.kind === 'ir') !== (kind === 'cab')) return false
  const gear = entryGear(entry)
  const compatible = compatibleGearsFor(kind)
  return gear ? compatible.has(gear) : compatible.size > 0
}

/** Everything a tone says about the gear it is of. */
export const toneSearchableText = (tone: Tone): string =>
  [tone.title, ...(tone.makes ?? []), ...(tone.tags ?? [])]
    .map((part) => (typeof part === 'string' ? part : part.name))
    .join(' ')

/** Whether a tone from the user's own TONE3000 lists is the gear a block asks for. */
export const accountToneMatches = (tone: Tone, kind: BlockKind, query: string): boolean =>
  compatibleGearsFor(kind).has(tone.gear) &&
  tone.format === (kind === 'cab' ? 'ir' : 'nam') &&
  scoreTextMatch(query, toneSearchableText(tone)) >= MIN_MATCH_SCORE

export function entrySearchableText(entry: Tone3000LibraryEntry): string {
  const parts = [entry.name, entry.toneTitle ?? '', entry.creator]
  if (entry.tone) {
    parts.push(...entry.tone.makes, ...entry.tone.tags)
    if (entry.tone.description) parts.push(entry.tone.description.slice(0, 120))
  }
  return parts.join(' ')
}

export const MIN_MATCH_SCORE = 0.6

/** The library with the captures a request names first, for a prompt that cannot list them all. */
export function rankLibraryForRequest(
  request: string,
  library: readonly Tone3000LibraryEntry[],
): Tone3000LibraryEntry[] {
  const asked = new Set(
    tokenize(request).flatMap((token, i, all) => [
      token,
      ...[token, token + all[i + 1]].flatMap((name) => SYNONYMS.get(name) ?? []).flatMap(words),
    ]),
  )
  const isBass = words(request).includes('bass')
  const relevance = (entry: Tone3000LibraryEntry) => {
    const text = new Set(words(entrySearchableText(entry)))
    const named = [...asked].filter((word) => text.has(word)).length
    return named * 2 + (isBass && text.has('bass') ? 1 : 0)
  }
  return library
    .map((entry) => ({ entry, score: relevance(entry) }))
    .toSorted((a, b) => b.score - a.score)
    .map(({ entry }) => entry)
}

/**
 * Resolves a natural-language gear query against the user's local library first,
 * then the curated Factory Pack manifest, and falls back to an unmatched placeholder.
 */
export function resolveBlueprintAsset(
  kind: BlockKind,
  query: string,
  library: readonly Tone3000LibraryEntry[],
): ResolvedAssetMatch {
  const gear = (kind === 'cab' || NAM_MODEL_KINDS.has(kind) ? kind : 'amp-cab') as Gear
  const compatible = compatibleGearsFor(kind)

  // Tier 1: Local cached library
  let bestLocal: { entry: Tone3000LibraryEntry; score: number; rank: number } | null = null
  for (const entry of library) {
    if (!entryFits(entry, kind)) continue
    const score = scoreTextMatch(query, entrySearchableText(entry))
    if (score < MIN_MATCH_SCORE) continue
    // Small preference for exact gear match (e.g. amp-cab over bare amp), then for known gear.
    const entryIs = entryGear(entry)
    const rank = score + (entryIs === kind ? 0.05 : entryIs ? 0.02 : 0)
    if (!bestLocal || rank > bestLocal.rank) bestLocal = { entry, score, rank }
  }
  if (bestLocal) {
    return {
      source: 'local',
      assetId: bestLocal.entry.id,
      name: bestLocal.entry.toneTitle ?? bestLocal.entry.name,
      score: bestLocal.score,
      query,
      gear: entryGear(bestLocal.entry) ?? gear,
    }
  }

  // Tier 2: Curated Factory Pack manifest (signals user can install starter pack)
  let bestFactory: { model: FactoryPackModel; score: number } | null = null
  for (const model of FACTORY_PACK.models) {
    if (!compatible.has(model.gear)) continue
    const score = scoreTextMatch(query, `${model.name} ${model.creator}`)
    if (score >= MIN_MATCH_SCORE && (!bestFactory || score > bestFactory.score)) {
      bestFactory = { model, score }
    }
  }
  if (bestFactory) {
    return {
      source: 'factory-pack',
      name: bestFactory.model.name,
      score: bestFactory.score,
      query,
      gear: bestFactory.model.gear,
      factoryModel: bestFactory.model,
    }
  }

  return {
    source: 'unmatched',
    name: query,
    score: 0,
    query,
    gear,
  }
}

/** The TONE3000 captures for a piece of gear, best match first. Only the gear's name is sent. */
export async function searchTone3000ForQuery(
  kind: BlockKind,
  query: string,
  pageSize = 6,
): Promise<Tone[]> {
  const gears = Array.from(compatibleGearsFor(kind))
  if (gears.length === 0) return []
  const res = await apiSearchTones({
    query,
    gears,
    format: kind === 'cab' ? 'ir' : 'nam',
    sort: 'best-match',
    pageSize,
  })
  return res.data
}
