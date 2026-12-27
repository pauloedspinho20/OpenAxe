import type { BlockKind } from '../engine/blocks/Block'
import { NAM_MODEL_KINDS } from '../engine/blocks/blockRegistry'
import { FACTORY_PACK, type FactoryPackModel } from '../factory/factoryPack'
import { apiListModels, apiSearchTones } from '../tone3000/client'
import { Tone3000Library, type Tone3000LibraryEntry } from '../tone3000/library'
import type { Gear, Tone, Tone3000Slot } from '../tone3000/types'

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

/** Common guitar-gear synonyms so "tubescreamer" matches "TS9 Tube Screamer", etc. */
const SYNONYMS: Record<string, readonly string[]> = {
  tubescreamer: ['ts9', 'ts808', 'tube', 'screamer', 'ibanez'],
  'tube-screamer': ['ts9', 'ts808', 'tube', 'screamer', 'ibanez'],
  ts9: ['tube', 'screamer', 'tubescreamer', 'ibanez'],
  ts808: ['tube', 'screamer', 'tubescreamer', 'ibanez'],
  '5150': ['5150', '5150iii', '6505', 'peavey', 'evh'],
  '6505': ['5150', 'peavey', '6505'],
  jcm800: ['jcm', '800', '2203', 'marshall'],
  sd1: ['sd-1', 'super', 'overdrive', 'boss'],
  ac30: ['ac30', 'vox'],
  deluxe: ['deluxe', 'reverb', 'fender'],
  super: ['super', 'reverb', 'fender'],
  mesa: ['mesa', 'boogie', 'rectifier', 'v30'],
  rectifier: ['rectifier', 'mesa', 'dual', 'triple'],
  v30: ['v30', 'vintage', '30', '4x12'],
}

function tokenize(text: string): string[] {
  return text
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()
    .split(/\s+/)
    .filter((t) => t.length > 0 && !STOP_WORDS.has(t))
}

function expandQueryTokens(query: string): Set<string> {
  const base = tokenize(query)
  const expanded = new Set<string>(base)
  // Also check concatenated bigrams like "tube screamer" -> "tubescreamer"
  for (let i = 0; i + 1 < base.length; i++) {
    const joined = `${base[i]}${base[i + 1]}`
    if (SYNONYMS[joined]) {
      for (const s of SYNONYMS[joined]!) expanded.add(s)
    }
  }
  for (const token of base) {
    const syns = SYNONYMS[token]
    if (syns) {
      for (const s of syns) expanded.add(s)
    }
  }
  return expanded
}

function scoreTextMatch(query: string, candidateText: string): number {
  const qNorm = query.toLowerCase().trim()
  const cNorm = candidateText.toLowerCase().trim()
  if (!qNorm || !cNorm) return 0
  if (cNorm.includes(qNorm)) return 1.0

  const baseTokens = tokenize(query)
  if (baseTokens.length === 0) return 0
  const expanded = expandQueryTokens(query)
  const candTokens = new Set(tokenize(candidateText))
  if (candTokens.size === 0) return 0

  let directHits = 0
  for (const t of baseTokens) {
    if (candTokens.has(t) || cNorm.includes(t)) directHits++
  }
  let synHits = 0
  for (const t of expanded) {
    if (candTokens.has(t)) synHits++
  }

  const directScore = directHits / baseTokens.length
  const synScore = Math.min(1, synHits / Math.max(1, baseTokens.length))
  return Math.max(directScore, synScore * 0.85)
}

function compatibleGearsFor(kind: BlockKind): ReadonlySet<Gear> {
  if (kind === 'cab') return new Set<Gear>(['cab'])
  if (kind === 'amp' || kind === 'amp-cab') return new Set<Gear>(['amp', 'amp-cab'])
  if (NAM_MODEL_KINDS.has(kind)) return new Set<Gear>([kind as Gear])
  return new Set<Gear>()
}

function entryGear(entry: Tone3000LibraryEntry): Gear {
  if (entry.tone?.gear) return entry.tone.gear
  return entry.kind === 'ir' ? 'cab' : 'amp-cab'
}

function entrySearchableText(entry: Tone3000LibraryEntry): string {
  const parts = [entry.name, entry.toneTitle ?? '', entry.creator]
  if (entry.tone) {
    parts.push(...entry.tone.makes, ...entry.tone.tags)
    if (entry.tone.description) parts.push(entry.tone.description.slice(0, 120))
  }
  return parts.join(' ')
}

const MIN_MATCH_SCORE = 0.45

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
  let bestLocal: { entry: Tone3000LibraryEntry; score: number } | null = null
  for (const entry of library) {
    const g = entryGear(entry)
    if (!compatible.has(g)) continue
    let score = scoreTextMatch(query, entrySearchableText(entry))
    // Small preference for exact gear match (e.g. amp-cab over bare amp)
    if (g === kind && score > 0) score = Math.min(1, score + 0.05)
    if (score >= MIN_MATCH_SCORE && (!bestLocal || score > bestLocal.score)) {
      bestLocal = { entry, score }
    }
  }
  if (bestLocal) {
    return {
      source: 'local',
      assetId: bestLocal.entry.id,
      name: bestLocal.entry.toneTitle ?? bestLocal.entry.name,
      score: bestLocal.score,
      query,
      gear: entryGear(bestLocal.entry),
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

/**
 * Opt-in TONE3000 catalog lookup for an unresolved gear query.
 * Only called when the user explicitly clicks "Search TONE3000" in the preview UI.
 */
export async function searchTone3000ForQuery(
  kind: BlockKind,
  query: string,
  pageSize = 3,
): Promise<Tone[]> {
  const gears = Array.from(compatibleGearsFor(kind))
  if (gears.length === 0) return []
  const format = kind === 'cab' ? 'ir' : 'nam'
  const res = await apiSearchTones({
    query,
    gears,
    format,
    sort: 'best-match',
    pageSize,
  })
  return res.data
}

/**
 * Downloads and caches a user-chosen TONE3000 search hit into the local library,
 * returning the cached library entry so the previewed rig block can bind to it immediately.
 */
export async function importTone3000Hit(
  tone: Tone,
  kind: BlockKind,
): Promise<Tone3000LibraryEntry> {
  const slot: Tone3000Slot = kind === 'cab' ? 'ir' : 'model'
  const modelsRes = await apiListModels(tone.id, { pageSize: 5 })
  const picked = modelsRes.data[0]
  if (!picked) {
    throw new Error(
      `No downloadable ${slot === 'ir' ? 'IR' : 'model'} files found for "${tone.title}"`,
    )
  }
  const assetId = `tone3000:${slot}:${picked.id}`
  return Tone3000Library.importAsset({
    id: assetId,
    kind: slot,
    name: picked.name || tone.title,
    creator: tone.user.username,
    sourceUrl: tone.url,
    toneTitle: tone.title,
    imageUrl: tone.images?.[0] ?? null,
    modelUrl: picked.model_url,
    tone: {
      id: tone.id,
      title: tone.title,
      description: tone.description,
      gear: tone.gear,
      format: tone.format,
      license: tone.license,
      images: tone.images,
      sizes: tone.sizes,
      makes: tone.makes.map((m) => m.name),
      tags: tone.tags.map((t) => t.name),
      downloads_count: tone.downloads_count,
      favorites_count: tone.favorites_count,
      models_count: tone.models_count,
      user: tone.user,
      created_at: tone.created_at ?? null,
      url: tone.url,
    },
    model: {
      id: picked.id,
      name: picked.name,
      size: picked.size,
      architecture_version: picked.architecture_version,
    },
  })
}
