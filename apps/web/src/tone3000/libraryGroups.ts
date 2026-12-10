import type { Tone3000LibraryEntry, Tone3000ToneSnapshot } from './library'

/**
 * One Library card: every downloaded file of one Tone3000 tone, so the
 * Library tab shows one card per model like the ALL tab does (the details
 * dialog lists the individual files). Files without a tone (local imports)
 * stay one card each.
 */
export interface LibraryGroup {
  key: string
  /** Newest import first. */
  entries: Tone3000LibraryEntry[]
  /** The newest import: what the card's LOAD button loads. */
  latest: Tone3000LibraryEntry
  title: string
  creator: string
  imageUrl: string | null
  /** Tone snapshot from any entry that has one, for the details dialog. */
  tone: Tone3000ToneSnapshot | null
}

function groupKey(e: Tone3000LibraryEntry): string {
  if (e.tone) return `tone:${e.tone.id}`
  // Entries imported before tone snapshots existed still carry the tone URL.
  if (/^https?:\/\//.test(e.sourceUrl)) return `url:${e.sourceUrl}`
  return `file:${e.id}`
}

/** Groups entries by tone, keeping the order of each group's newest import. */
export function groupLibraryByTone(entries: Tone3000LibraryEntry[]): LibraryGroup[] {
  const byKey = new Map<string, Tone3000LibraryEntry[]>()
  for (const e of [...entries].sort((a, b) => b.importedAt - a.importedAt)) {
    const key = groupKey(e)
    const list = byKey.get(key)
    if (list) list.push(e)
    else byKey.set(key, [e])
  }
  const groups: LibraryGroup[] = []
  for (const [key, list] of byKey) {
    const [latest] = list
    if (!latest) continue
    const tone = list.find((e) => e.tone)?.tone ?? null
    groups.push({
      key,
      entries: list,
      latest,
      title: key.startsWith('file:')
        ? latest.name
        : (tone?.title ?? list.find((e) => e.toneTitle)?.toneTitle ?? latest.name),
      creator: tone?.user.username ?? latest.creator,
      imageUrl: tone?.images?.[0] ?? list.find((e) => e.imageUrl)?.imageUrl ?? null,
      tone,
    })
  }
  return groups
}
