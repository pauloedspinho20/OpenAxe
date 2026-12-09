/**
 * THEORY's library clean-up (issue #522): delete old generated exercises,
 * keeping the newest ones and anything starred, tracked or practised.
 */
import { Select } from '@openaxe/ui'

import { useMediaStore } from '../mediaStore'
import { CLEANUP_CHOICES, generatedToDelete, isGenerated } from './cleanup'

export function GeneratedCleanup() {
  const items = useMediaStore((s) => s.items)
  const count = items.filter(isGenerated).length
  if (count === 0) return null
  const run = async (keep: number) => {
    const ids = generatedToDelete(items, keep)
    if (ids.length === 0) {
      alert('Nothing to delete: the rest are starred, tracked or practised.')
      return
    }
    const n = `${ids.length} generated exercise${ids.length === 1 ? '' : 's'}`
    if (!confirm(`Delete ${n}? Starred, tracked and practised ones are kept.`)) return
    const { removeItem } = useMediaStore.getState()
    for (const id of ids) await removeItem(id)
  }
  return (
    <Select
      value=""
      onChange={(e) => {
        const keep = Number(e.target.value)
        if (e.target.value !== '') void run(keep)
      }}
      aria-label="Clean up generated exercises"
      title={`${count} generated exercise${count === 1 ? '' : 's'} in the library`}
    >
      <option value="">Clean up…</option>
      {CLEANUP_CHOICES.map((c) => (
        <option key={c.keep} value={c.keep}>
          {c.label}
        </option>
      ))}
    </Select>
  )
}
