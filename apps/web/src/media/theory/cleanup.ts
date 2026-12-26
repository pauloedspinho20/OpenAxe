/**
 * Cleaning up generated exercises (issue #522). Every combination of THEORY
 * settings writes a new `.atex` to the library; these pick which generated
 * (theory-tagged) items to delete. Items you starred, gave a learning status
 * or practised are always kept. Pure.
 */
import { FACTORY_TAG, THEORY_TAG } from '../mediaViews'

export interface CleanupItem {
  id: string
  addedAt: number
  tags?: readonly string[] | undefined
  favorite?: boolean | undefined
  status?: string | null | undefined
  runs?: readonly unknown[] | undefined
}

export const isGenerated = (i: CleanupItem) =>
  (i.tags ?? []).includes(THEORY_TAG) && !(i.tags ?? []).includes(FACTORY_TAG)

/** Starred, tracked or practised: the user cares about it. */
export const isKept = (i: CleanupItem) => !!i.favorite || !!i.status || (i.runs?.length ?? 0) > 0

/**
 * Ids to delete so only the newest `keep` generated items remain (0 = all
 * of them), counting the kept ones toward the newest.
 */
export function generatedToDelete(items: readonly CleanupItem[], keep: number): string[] {
  return items
    .filter(isGenerated)
    .sort((a, b) => b.addedAt - a.addedAt)
    .slice(Math.max(0, keep))
    .filter((i) => !isKept(i))
    .map((i) => i.id)
}

export const CLEANUP_CHOICES: readonly { keep: number; label: string }[] = [
  { keep: 10, label: 'Keep the newest 10' },
  { keep: 25, label: 'Keep the newest 25' },
  { keep: 0, label: 'Delete all generated' },
]
