import { useEffect, useState } from 'react'
import type { ReactNode } from 'react'
import { HardwareButton, OutlineButton } from '@openaxe/ui'
import { PICKS } from '../../tone3000/picks'
import { loadCreatorShelf, loadPinnedShelf } from '../../tone3000/picksLoader'
import type { Gear, Tone } from '../../tone3000/types'
import { CardSkeleton } from './CardSkeleton'
import styles from './PicksShelves.module.css'

interface Props {
  gear: Gear
  /** Renders one tone as the dialog's regular result card (an `<li>`). */
  renderCard: (tone: Tone) => ReactNode
  /** Opens the creator's full list in the normal results view. */
  onSeeAll: (username: string) => void
  /** A shelf request failed because the user hasn't connected Tone3000. */
  onNeedsConnect: () => void
}

type ShelfState = Tone[] | 'loading' | 'failed'

const NOT_AUTHENTICATED = 'Not authenticated'

/**
 * Editor-curated "Picked by OpenAxe" startup view for the catalog's ALL tab
 * (issue #535). Titles, images and creators are fetched live and only kept in
 * memory (see tone3000/picksLoader.ts) - the picks file holds IDs only.
 */
export function PicksShelves({ gear, renderCard, onSeeAll, onNeedsConnect }: Props) {
  const picks = PICKS[gear]
  const [pinned, setPinned] = useState<ShelfState>('loading')
  // Pinned tones fetched so far while the shelf is still loading: each card
  // shows as soon as its own data is in.
  const [pinnedSoFar, setPinnedSoFar] = useState<Tone[]>([])
  const [byCreator, setByCreator] = useState<Record<string, ShelfState>>({})

  useEffect(() => {
    let cancelled = false
    const fail = (err: unknown) => {
      if (cancelled) return false
      if (err instanceof Error && err.message === NOT_AUTHENTICATED) onNeedsConnect()
      return true
    }
    setPinned(picks.tones.length ? 'loading' : [])
    setPinnedSoFar([])
    setByCreator(Object.fromEntries(picks.creators.map((c) => [c.username, 'loading' as const])))
    // The loader serializes requests, so firing them all is rate-limit safe.
    if (picks.tones.length) {
      loadPinnedShelf(gear, (tones) => !cancelled && setPinnedSoFar(tones)).then(
        (tones) => !cancelled && setPinned(tones),
        (err) => fail(err) && setPinned('failed'),
      )
    }
    for (const { username } of picks.creators) {
      loadCreatorShelf(username, gear).then(
        (tones) => !cancelled && setByCreator((s) => ({ ...s, [username]: tones })),
        (err) => fail(err) && setByCreator((s) => ({ ...s, [username]: 'failed' })),
      )
    }
    return () => {
      cancelled = true
    }
    // onNeedsConnect is a stable setter wrapper in the parent.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [gear])

  const pinnedIds = new Set(Array.isArray(pinned) ? pinned.map((t) => t.id) : [])

  const shelf = (
    key: string,
    title: string,
    state: ShelfState,
    onSeeAllClick?: () => void,
    uncapped = false,
    soFar: Tone[] = [],
    expected = 8,
  ): ReactNode => {
    if (state === 'failed' || (Array.isArray(state) && state.length === 0)) return null
    return (
      <section key={key} className={styles.shelf} aria-label={title}>
        <div className={styles.shelfHead}>
          <h3 className={`label ${styles.shelfTitle}`}>{title}</h3>
          {onSeeAllClick && Array.isArray(state) && (
            <OutlineButton onClick={onSeeAllClick} aria-label={`See all tones from ${title}`}>
              See all
            </OutlineButton>
          )}
        </div>
        {state === 'loading' && soFar.length > 0 ? (
          <ul className={`${styles.shelfRow} ${uncapped ? styles.uncapped : ''}`} aria-busy="true">
            {soFar.map((tone) => renderCard(tone))}
            {Array.from({ length: Math.max(0, expected - soFar.length) }, (_, i) => (
              <CardSkeleton key={`skeleton-${i}`} as="li" />
            ))}
          </ul>
        ) : state === 'loading' ? (
          <div className={styles.skeletonRow} aria-busy="true" aria-label={`Loading ${title}`}>
            {/* As many as the widest shelf shows. */}
            {Array.from({ length: 8 }, (_, i) => (
              <CardSkeleton key={i} />
            ))}
          </div>
        ) : (
          <ul className={`${styles.shelfRow} ${uncapped ? styles.uncapped : ''}`}>
            {state.map((tone) => renderCard(tone))}
          </ul>
        )}
      </section>
    )
  }

  return (
    <div className={styles.picks} data-tour="t3k-picks">
      <span className={`label ${styles.picksLabel}`}>
        Picked by OpenAxe<span className={styles.picksSub}> · popular starting points</span>
      </span>

      {picks.tones.length > 0 &&
        shelf('pinned', 'Pinned', pinned, undefined, true, pinnedSoFar, picks.tones.length)}
      {picks.creators.map((c) => {
        const state = byCreator[c.username] ?? 'loading'
        // A pinned tone already has its own card above; don't repeat it.
        const deduped = Array.isArray(state) ? state.filter((t) => !pinnedIds.has(t.id)) : state
        return shelf(c.username, c.username, deduped, () => onSeeAll(c.username))
      })}
    </div>
  )
}

interface ToolbarProps {
  gear: Gear
  /** Runs a plain text query for a brand chip. */
  onBrand: (brand: string) => void
  /** Leaves the shelf view for the full, filterable catalog. */
  onBrowseAll: () => void
}

/**
 * Brand chips + "Browse full catalog", rendered inside the dialog's filter row
 * (desktop: same line as search/format/sort; phones: its own wrapped row).
 */
export function PicksToolbar({ gear, onBrand, onBrowseAll }: ToolbarProps) {
  const { brands } = PICKS[gear]
  return (
    <div className={styles.toolbar} role="group" aria-label="Search by brand">
      {brands.map((brand) => (
        <button key={brand} type="button" className={styles.chip} onClick={() => onBrand(brand)}>
          {brand}
        </button>
      ))}
      <span className={styles.browseAll}>
        <HardwareButton label="BROWSE FULL CATALOG" onClick={onBrowseAll} />
      </span>
    </div>
  )
}
