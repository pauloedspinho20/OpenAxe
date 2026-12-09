import { useEffect, useState } from 'react'
import { useTone3000Auth } from '../../tone3000/authStore'
import { useTone3000Browser } from '../../tone3000/browserStore'
import { Tone3000Library, useTone3000Library } from '../../tone3000/library'
import type { Tone3000LibraryEntry } from '../../tone3000/library'
import {
  apiListCreatedTones,
  apiListFavoritedTones,
  apiListMakes,
  apiListModels,
  apiListTags,
  apiSearchTones,
} from '../../tone3000/client'
import type { BlockLoadTarget } from '../../tone3000/importService'
import type { Tone } from '../../tone3000/types'
import type { Tone3000ToneSnapshot } from '../../tone3000/library'
import { bulkDownloadToneModels } from '../../tone3000/bulkDownload'
import {
  importAccountTones,
  type AccountImportProgress,
  type AccountImportScope,
} from '../../tone3000/accountImport'
import { NamModelDetails } from '../grid/NamModelDetails/NamModelDetails'
import { useIsMobile } from '../../hooks/useViewport'
import {
  ButtonGroup,
  Dialog,
  HardwareButton,
  HelpIcon,
  MixerIcon,
  OutlineButton,
  Pagination,
  Select,
} from '@openaxe/ui'
import { startTour } from '../../onboarding/tourRunner'
import tone3000Logo from '../../assets/tone3000/tone3000-logo.svg'
import { PicksShelves } from './PicksShelves'
import styles from './Tone3000Browser.module.css'
import { CloseIcon } from '../../../../../packages/ui/src/icons/GeneraIcons'

/** Max results /tones/search and /tones/favorited return per page (per API docs). */
const SEARCH_PAGE_SIZE = 25

interface Props {
  /** Loads an imported model/IR into the target Amp/Cab block (null = engine off). */
  target: BlockLoadTarget | null
  context: AudioContext | null
}

type Scope = 'browse' | 'library' | 'favorites' | 'created'
type ViewMode = 'list' | 'cards'

interface SearchState {
  query: string
  format: '' | Tone['format']
  sort: 'trending' | 'newest' | 'oldest' | 'downloads-all-time' | 'best-match'
}

const DEFAULT_SEARCH: SearchState = { query: '', format: '', sort: 'trending' }
const NOT_AUTHENTICATED = 'Not authenticated'

const GEAR_LABELS: Record<Tone['gear'], string> = {
  amp: 'AMP MODEL',
  'amp-cab': 'AMP+CAB MODEL',
  pedal: 'PEDAL MODEL',
  outboard: 'OUTBOARD MODEL',
  space: 'SPACE MODEL',
  cab: 'CAB IR',
}

function matchesQuery(text: string, query: string): boolean {
  return !query || text.toLowerCase().includes(query.trim().toLowerCase())
}

export function Tone3000Browser({ target, context }: Props) {
  const isMobile = useIsMobile()
  const browser = useTone3000Browser()
  const auth = useTone3000Auth()
  const library = useTone3000Library((s) => s.entries)
  const [scope, setScope] = useState<Scope>('browse')
  const [viewMode, setViewMode] = useState<ViewMode>('cards')
  const [filtersOpen, setFiltersOpen] = useState(false)
  const [search, setSearch] = useState<SearchState>(DEFAULT_SEARCH)
  const [debouncedQuery, setDebouncedQuery] = useState('')
  const [tones, setTones] = useState<Tone[]>([])
  const [total, setTotal] = useState(0)
  const [page, setPage] = useState(1)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [needsConnect, setNeedsConnect] = useState(false)
  const [importError, setImportError] = useState<string | null>(null)
  const [makes, setMakes] = useState<string[]>([])
  const [tags, setTags] = useState<string[]>([])
  const [makesValue, setMakesValue] = useState('')
  const [tagsValue, setTagsValue] = useState('')
  /** Lowercase catalog username set by a picks shelf's "See all" (#535). */
  const [creatorFilter, setCreatorFilter] = useState('')
  /** User chose "Browse full catalog" over the curated picks (#535). */
  const [showAll, setShowAll] = useState(false)
  const [detailTone, setDetailTone] = useState<Tone | Tone3000ToneSnapshot | null>(null)
  const [quickDownloadingToneId, setQuickDownloadingToneId] = useState<number | null>(null)
  const [accountScope, setAccountScope] = useState<AccountImportScope>('all')
  const [accountBusy, setAccountBusy] = useState(false)
  const [accountProgress, setAccountProgress] = useState<AccountImportProgress | null>(null)
  const [confirmDeleteEntry, setConfirmDeleteEntry] = useState<Tone3000LibraryEntry | null>(null)

  useEffect(() => {
    void Tone3000Library.refresh()
  }, [])

  // Debounce the free-text query (rate limit is 100 req/min).
  useEffect(() => {
    const t = setTimeout(() => {
      setPage(1)
      setDebouncedQuery(search.query)
    }, 350)
    return () => clearTimeout(t)
  }, [search.query])

  // Deliverable taxonomies (makes/tags) for the autocomplete datalists - browse only.
  useEffect(() => {
    if (scope !== 'browse') return
    const t = setTimeout(
      () =>
        void apiListMakes(makesValue)
          .then((r) => setMakes(r.data.map((m) => m.name)))
          .catch(() => setMakes([])),
      300,
    )
    return () => clearTimeout(t)
  }, [scope, makesValue])

  useEffect(() => {
    if (scope !== 'browse') return
    const t = setTimeout(
      () =>
        void apiListTags(tagsValue)
          .then((r) => setTags(r.data.map((t) => t.name)))
          .catch(() => setTags([])),
      300,
    )
    return () => clearTimeout(t)
  }, [scope, tagsValue])

  useEffect(() => {
    setPage(1)
  }, [scope])

  // Curated startup view (#535): ALL tab with no query and no filters. Any
  // typed query or filter leaves it immediately, so nothing is ever blocked.
  const isPicksView =
    scope === 'browse' &&
    !showAll &&
    !search.query &&
    !debouncedQuery &&
    !search.format &&
    search.sort === 'trending' &&
    !makesValue &&
    !tagsValue &&
    !creatorFilter

  // After connecting, let the shelves remount and fetch again.
  useEffect(() => {
    if (auth.status === 'connected') setNeedsConnect(false)
  }, [auth.status])

  // The search itself, keyed on the settled filters. Re-runs after connect
  // (auth.status in deps) for the lazy-auth flow. Browse, Favorites, and
  // Created share this effect - all three are paginated Tone lists, just
  // from different endpoints, and Favorites/Created skip the free-text/
  // format/sort/makes/tags filters only the search endpoint supports.
  useEffect(() => {
    const activeGear = browser.target?.gear ?? browser.previewGear
    if (scope === 'library' || !browser.open || !activeGear) return
    // The picks view loads its own shelves; skip the trending search entirely.
    if (isPicksView) return
    // A typed query is still inside its debounce window: wait for it to settle
    // instead of firing a stale-query request first (#535 brand chips/typing).
    if (search.query !== debouncedQuery) return
    let cancelled = false
    setLoading(true)
    setError(null)
    const request =
      scope === 'favorites'
        ? apiListFavoritedTones({
            page,
            pageSize: SEARCH_PAGE_SIZE,
            gear: activeGear,
          })
        : scope === 'created'
          ? apiListCreatedTones({
              page,
              pageSize: SEARCH_PAGE_SIZE,
              gear: activeGear,
            })
          : apiSearchTones({
              query: debouncedQuery,
              page,
              pageSize: SEARCH_PAGE_SIZE,
              sort: search.sort,
              architecture: 2,
              gears: [activeGear],
              ...(search.format ? { format: search.format } : {}),
              ...(makesValue ? { makes: [makesValue] } : {}),
              ...(tagsValue ? { tags: [tagsValue] } : {}),
              ...(creatorFilter ? { creators: [creatorFilter] } : {}),
            })
    request
      .then((res) => {
        if (cancelled) return
        setTones(res.data)
        setTotal(res.total)
        setNeedsConnect(false)
      })
      .catch((err: unknown) => {
        if (cancelled) return
        const message = err instanceof Error ? err.message : String(err)
        if (message === NOT_AUTHENTICATED) {
          setNeedsConnect(true)
          setTones([])
          setError(null)
        } else {
          setError(message)
        }
      })
      .finally(() => {
        if (!cancelled) setLoading(false)
      })
    return () => {
      cancelled = true
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    scope,
    debouncedQuery,
    page,
    browser.open,
    browser.target,
    browser.previewGear,
    search.format,
    search.sort,
    makesValue,
    tagsValue,
    creatorFilter,
    isPicksView,
    search.query,
    auth.status,
  ])

  const reloadFromLibrary = async (entry: Tone3000LibraryEntry) => {
    if (!target || !context) return
    const blob = await Tone3000Library.getBlob(entry.id)
    if (!blob) return
    if (entry.kind === 'model') {
      await target.loadModel(await blob.text(), { id: entry.id, name: entry.name })
    } else {
      const audioBuffer = await context.decodeAudioData(await blob.arrayBuffer())
      target.loadIR(audioBuffer, { id: entry.id, name: entry.name })
    }
    await Tone3000Library.notifyLoaded()
    close()
  }

  const hasCachedForTone = (tone: Tone) => library.some((e) => e.sourceUrl === tone.url)

  const handleQuickDownloadAll = async (tone: Tone) => {
    const activeGear = browser.target?.gear ?? browser.previewGear
    if (!activeGear) return
    const slot: 'model' | 'ir' = browser.target?.slot ?? (activeGear === 'cab' ? 'ir' : 'model')
    setQuickDownloadingToneId(tone.id)
    setImportError(null)
    try {
      let res = await apiListModels(tone.id, { pageSize: 50, architecture: 2 })
      if (res.data.length === 0) {
        res = await apiListModels(tone.id, { pageSize: 50 })
      }
      const result = await bulkDownloadToneModels({ tone, models: res.data, slot })
      if (result.failed > 0) {
        setImportError(
          `Download: ${result.ok} ok, ${result.skipped} skipped, ${result.failed} failed. ${result.errors.join('; ')}`,
        )
      } else if (result.ok > 0 || result.skipped > 0) {
        setImportError(
          `${result.ok} downloaded, ${result.skipped} already cached. Open details to pick a file.`,
        )
      }
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err)
      if (message === NOT_AUTHENTICATED) {
        setNeedsConnect(true)
        setImportError(
          'Downloading needs a Tone3000 account connection — connect above, then retry.',
        )
      } else {
        setImportError(`Download failed: ${message}`)
      }
    } finally {
      setQuickDownloadingToneId(null)
    }
  }

  const handleQuickLoadFirst = async (tone: Tone) => {
    const cached = library
      .filter((e) => e.sourceUrl === tone.url)
      .sort((a, b) => b.importedAt - a.importedAt)
    const entry = cached[0]
    if (!entry) return
    await reloadFromLibrary(entry)
  }

  const handleAccountImport = async () => {
    setAccountBusy(true)
    setImportError(null)
    setAccountProgress(null)
    try {
      const result = await importAccountTones({
        scope: accountScope,
        onProgress: (p) => setAccountProgress(p),
      })
      setAccountProgress(null)
      await Tone3000Library.refresh()
      if (result.tones === 0) {
        setImportError('No tones found for that scope in your Tone3000 account.')
      } else if (result.failed > 0) {
        setImportError(
          `Import: ${result.ok} downloaded, ${result.skipped} already cached, ${result.failed} failed. ${result.errors.slice(0, 3).join('; ')}${result.errors.length > 3 ? '…' : ''}`,
        )
      } else {
        setImportError(
          `Imported ${result.tones} tone(s): ${result.ok} downloaded, ${result.skipped} already cached.`,
        )
      }
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err)
      if (message === NOT_AUTHENTICATED) {
        setNeedsConnect(true)
        setImportError(
          'Importing your account tones needs a Tone3000 connection — connect above, then retry.',
        )
      } else {
        setImportError(`Account import failed: ${message}`)
      }
      setAccountProgress(null)
    } finally {
      setAccountBusy(false)
    }
  }

  const close = () => {
    browser.closeBrowser()
    setScope('browse')
    setFiltersOpen(false)
    setSearch(DEFAULT_SEARCH)
    setDebouncedQuery('')
    setCreatorFilter('')
    setShowAll(false)
    setTones([])
    setTotal(0)
    setPage(1)
    setError(null)
    setNeedsConnect(false)
    setImportError(null)
    setDetailTone(null)
    setQuickDownloadingToneId(null)
    setAccountProgress(null)
  }

  if (!browser.open || (!browser.target && !browser.previewGear)) return null

  const gear: Tone['gear'] = browser.target?.gear ?? browser.previewGear ?? 'amp'
  const slot: 'model' | 'ir' = browser.target?.slot ?? (gear === 'cab' ? 'ir' : 'model')
  const isBrowseOnly = browser.target === null
  const totalPages = Math.ceil(total / SEARCH_PAGE_SIZE)
  const listClass = viewMode === 'cards' ? styles.cardsGrid : styles.list
  const cardClass = `${styles.card} ${viewMode === 'cards' ? styles.cardVertical : ''}`
  const filteredLibrary = library.filter(
    (e) =>
      e.kind === 'model' &&
      (matchesQuery(e.name, search.query) ||
        matchesQuery(e.creator, search.query) ||
        matchesQuery(e.toneTitle ?? '', search.query)),
  )
  const LIBRARY_PAGE_SIZE = SEARCH_PAGE_SIZE
  const libraryTotalPages = Math.ceil(filteredLibrary.length / LIBRARY_PAGE_SIZE)
  const pagedLibrary = filteredLibrary.slice(
    (page - 1) * LIBRARY_PAGE_SIZE,
    page * LIBRARY_PAGE_SIZE,
  )
  const activeFilterCount =
    (search.format ? 1 : 0) +
    (search.sort !== 'trending' ? 1 : 0) +
    (makesValue ? 1 : 0) +
    (tagsValue ? 1 : 0) +
    (creatorFilter ? 1 : 0)
  const backToPicks = () => {
    setShowAll(false)
    setCreatorFilter('')
    setSearch(DEFAULT_SEARCH)
    setDebouncedQuery('')
    setMakesValue('')
    setTagsValue('')
    setPage(1)
  }
  const showBrowseFilters = scope === 'browse' && (!isMobile || filtersOpen)

  const renderToneCard = (tone: Tone, className: string) => {
    const inLibrary = library.some((e) => e.sourceUrl === tone.url)
    const hasCached = hasCachedForTone(tone)
    const isDownloading = quickDownloadingToneId === tone.id
    return (
      <li key={tone.id} className={className}>
        <button
          type="button"
          className={styles.cardHeader}
          onClick={() => setDetailTone(tone)}
          aria-label={`View details for ${tone.title}`}
        >
          {tone.images?.[0] ? (
            <div className={styles.cardImageContainer}>
              <img
                src={tone.images[0]}
                alt=""
                className={styles.cardImage}
                loading="lazy"
                draggable={false}
              />
              {inLibrary && <span className={styles.inLibraryBadge}>LIBRARY</span>}
            </div>
          ) : (
            <div className={styles.cardImageContainer}>
              <div className={styles.cardImage} />
              {inLibrary && <span className={styles.inLibraryBadge}>LIBRARY</span>}
            </div>
          )}
          <span className={styles.cardInfo}>
            <span className={styles.cardTitle}>{tone.title}</span>
            <span className={`label ${styles.cardMeta}`}>
              {tone.gear} · {tone.format.toUpperCase()} · {tone.downloads_count} DL
            </span>
            <span className={`label ${styles.cardCredit}`}>Captured by {tone.user.username}</span>
          </span>
        </button>
        <div className={styles.cardActions}>
          <OutlineButton
            title="Model Details"
            onClick={() => setDetailTone(tone)}
            aria-label={`View details for ${tone.title}`}
          >
            <MixerIcon size={16} />
          </OutlineButton>
          <OutlineButton
            disabled={isDownloading || (hasCached && isBrowseOnly)}
            onClick={(e) => {
              e.stopPropagation()
              if (hasCached) void handleQuickLoadFirst(tone)
              else void handleQuickDownloadAll(tone)
            }}
            title={
              hasCached
                ? isBrowseOnly
                  ? 'Place an Amp or Cab block to load models'
                  : 'Load first cached file into active block'
                : 'Download all files'
            }
          >
            {isDownloading ? '…' : hasCached ? 'LOAD' : '⬇ Download'}
          </OutlineButton>
        </div>
      </li>
    )
  }

  return (
    <Dialog
      open={true}
      onClose={close}
      title={`TONE3000 CATALOG · ${GEAR_LABELS[gear]}`}
      width="min(1040px, 96vw)"
      zIndex={300}
      mobilePresentation="fullscreen"
      headerContent={
        <div className={styles.tabs} data-tour="t3k-scope">
          <ButtonGroup
            label="Library scope"
            className={styles.scopeTabs}
            value={scope}
            onChange={setScope}
            scrollable={isMobile}
            items={[
              { value: 'browse', label: 'ALL' },
              {
                value: 'library',
                label: `LIBRARY (${library.filter((e) => e.kind === 'model').length})`,
              },
              { value: 'favorites', label: 'FAVORITES' },
              { value: 'created', label: 'MY MODELS' },
            ]}
          />
          {(!isPicksView || !isMobile) && (
            <div className={styles.tabsActions}>
              {!isPicksView && (
                <ButtonGroup
                  label="View mode"
                  value={viewMode}
                  onChange={setViewMode}
                  items={[
                    { value: 'cards', label: '▦', ariaLabel: 'Card view', title: 'Card view' },
                    { value: 'list', label: '☰', ariaLabel: 'List view', title: 'List view' },
                  ]}
                />
              )}
              {/* On phones the app's Help menu already lists every tour; skip it here to save a row. */}
              {!isMobile && (
                <HardwareButton
                  size="small"
                  icon={<HelpIcon size={14} />}
                  iconOnly
                  label="Tour this dialog"
                  title="Tour Tone3000 catalog"
                  onClick={() => void startTour('tone3000')}
                />
              )}
            </div>
          )}
        </div>
      }
    >
      {auth.error && <p className={styles.error}>{auth.error}</p>}
      {importError && <p className={styles.error}>{importError}</p>}
      {error && <p className={styles.error}>{error}</p>}

      {scope !== 'library' && (
        <div className={styles.content}>
          <div className={styles.filters} data-tour="t3k-filters">
            <div className={styles.searchRow} data-tour="t3k-search">
              <input
                type="text"
                placeholder="Search tones…"
                value={search.query}
                onChange={(e) => setSearch((s) => ({ ...s, query: e.target.value }))}
                className={styles.input}
              />
              {isMobile && scope === 'browse' && (
                <HardwareButton
                  size="small"
                  label={activeFilterCount > 0 ? `Filters (${activeFilterCount})` : 'Filters'}
                  active={filtersOpen || activeFilterCount > 0}
                  ariaExpanded={filtersOpen}
                  onClick={() => setFiltersOpen((v) => !v)}
                />
              )}
            </div>
            {showBrowseFilters && (
              <div className={styles.filterRow}>
                <Select
                  value={search.format}
                  onChange={(e) =>
                    setSearch((s) => ({ ...s, format: e.target.value as Tone['format'] }))
                  }
                  aria-label="Format"
                >
                  <option value="">All formats</option>
                  <option value="nam">NAM</option>
                  <option value="ir">IR</option>
                </Select>
                <Select
                  value={search.sort}
                  onChange={(e) =>
                    setSearch((s) => ({ ...s, sort: e.target.value as SearchState['sort'] }))
                  }
                  aria-label="Sort"
                >
                  <option value="trending">Trending</option>
                  <option value="newest">Newest</option>
                  <option value="oldest">Oldest</option>
                  <option value="downloads-all-time">Most downloaded</option>
                  <option value="best-match">Best match</option>
                </Select>
              </div>
            )}

            {showBrowseFilters && (
              <div className={styles.filterRow}>
                <input
                  type="text"
                  list="t3k-makes"
                  placeholder="Makes…"
                  value={makesValue}
                  onChange={(e) => setMakesValue(e.target.value)}
                  className={styles.input}
                />
                <datalist id="t3k-makes">
                  {makes.map((m) => (
                    <option key={m} value={m} />
                  ))}
                </datalist>
                <input
                  type="text"
                  list="t3k-tags"
                  placeholder="Tags…"
                  value={tagsValue}
                  onChange={(e) => setTagsValue(e.target.value)}
                  className={styles.input}
                />
                <datalist id="t3k-tags">
                  {tags.map((t) => (
                    <option key={t} value={t} />
                  ))}
                </datalist>
              </div>
            )}
          </div>

          {scope === 'favorites' && (
            <p className={styles.hint}>
              Tones you've favorited on tone3000.com - filtered by title, from {GEAR_LABELS[gear]}.
            </p>
          )}

          {scope === 'created' && (
            <p className={styles.hint}>
              Tones you've uploaded to tone3000.com - filtered by title, from {GEAR_LABELS[gear]}.
            </p>
          )}

          {needsConnect && (
            <div className={styles.connect}>
              <p className={styles.connectText}>
                Browsing/importing Tone3000 content uses your Tone3000 account. Connect once; your
                refresh token is kept on this device for future sessions.
              </p>
              <HardwareButton label="Connect Tone3000" onClick={() => void auth.connect()} />
            </div>
          )}

          {scope === 'browse' && !isPicksView && (
            <div className={styles.picksBar}>
              <OutlineButton onClick={backToPicks} title="Back to Picked by OpenAxe">
                ← Picks
              </OutlineButton>
              {creatorFilter && (
                <span className={`label ${styles.creatorChip}`}>
                  Creator: {creatorFilter}
                  <button
                    type="button"
                    className={styles.creatorChipClear}
                    onClick={() => setCreatorFilter('')}
                    aria-label={`Clear creator filter ${creatorFilter}`}
                  >
                    <CloseIcon size={12} />
                  </button>
                </span>
              )}
            </div>
          )}

          {isPicksView ? (
            !needsConnect && (
              <PicksShelves
                gear={gear}
                renderCard={(tone) => renderToneCard(tone, `${styles.card} ${styles.cardVertical}`)}
                onSeeAll={(username) => {
                  setCreatorFilter(username)
                  setPage(1)
                }}
                onBrand={(brand) => setSearch((s) => ({ ...s, query: brand }))}
                onBrowseAll={() => setShowAll(true)}
                onNeedsConnect={() => setNeedsConnect(true)}
              />
            )
          ) : loading ? (
            <div className={styles.loadingWrapper} aria-busy="true" aria-live="polite">
              <div className={styles.spinner} role="status" aria-label="Loading" />
            </div>
          ) : (
            <>
              {!needsConnect && tones.length === 0 && !error && (
                <div className={styles.empty} role="status">
                  <p className={styles.emptyTitle}>
                    {scope === 'favorites'
                      ? 'No favorites yet'
                      : scope === 'created'
                        ? 'No uploaded tones yet'
                        : 'No tones match'}
                  </p>
                  <p className={styles.hint}>
                    {scope === 'favorites'
                      ? `Favorite ${GEAR_LABELS[gear].toLowerCase()}s on tone3000.com and they will show up here.`
                      : scope === 'created'
                        ? `Tones you upload to tone3000.com appear here for ${GEAR_LABELS[gear].toLowerCase()}s.`
                        : 'Try different words or fewer filters.'}
                  </p>
                  {scope === 'browse' ? (
                    <OutlineButton onClick={backToPicks}>Back to Picks</OutlineButton>
                  ) : (
                    <OutlineButton onClick={() => setScope('browse')}>
                      Browse the catalog
                    </OutlineButton>
                  )}
                </div>
              )}

              <ul className={listClass} data-tour="t3k-results">
                {tones
                  .filter(
                    (tone) =>
                      (scope !== 'favorites' && scope !== 'created') ||
                      matchesQuery(tone.title, search.query),
                  )
                  .map((tone) => renderToneCard(tone, cardClass))}
              </ul>
              <Pagination page={page} totalPages={totalPages} onPageChange={setPage} />
            </>
          )}
        </div>
      )}

      {scope === 'library' && (
        <div className={styles.content}>
          <div className={styles.accountImportRow}>
            <Select
              value={accountScope}
              onChange={(e) => setAccountScope(e.target.value as AccountImportScope)}
              aria-label="Account tones scope"
              disabled={accountBusy}
            >
              <option value="all">All</option>
              <option value="downloaded">Downloaded</option>
              <option value="favorited">Favorited</option>
              <option value="created">My models</option>
            </Select>
            <HardwareButton
              label={
                accountProgress
                  ? `Importing ${accountProgress.currentTone}/${accountProgress.totalTones}…`
                  : 'Import from Tone3000 account'
              }
              disabled={accountBusy || auth.status !== 'connected'}
              onClick={() => void handleAccountImport()}
            />
            {auth.status !== 'connected' && !accountBusy && (
              <OutlineButton onClick={() => void auth.connect()}>Connect Tone3000</OutlineButton>
            )}
          </div>
          {accountProgress && (
            <p className={styles.hint}>
              {accountProgress.status === 'fetching_models'
                ? `Fetching models for ${accountProgress.toneTitle}…`
                : accountProgress.status === 'downloading'
                  ? `Downloading ${accountProgress.toneTitle}…`
                  : `${accountProgress.toneTitle} — ${accountProgress.status}`}{' '}
              {accountProgress.currentTone}/{accountProgress.totalTones} tones
            </p>
          )}
          <div className={styles.filters}>
            <input
              type="text"
              placeholder="Filter your library…"
              value={search.query}
              onChange={(e) => setSearch((s) => ({ ...s, query: e.target.value }))}
              className={styles.input}
            />
          </div>
          {library.length === 0 && (
            <div className={styles.empty} role="status">
              <p className={styles.emptyTitle}>Your library is empty</p>
              <p className={styles.hint}>
                Models you download are saved on this device and load into a block with one click,
                even offline.
              </p>
              <HardwareButton
                label="Browse Picked by OpenAxe"
                onClick={() => {
                  backToPicks()
                  setScope('browse')
                }}
              />
            </div>
          )}
          {library.length > 0 && filteredLibrary.length === 0 && (
            <p className={styles.hint}>No library items match.</p>
          )}
          <ul className={listClass}>
            {pagedLibrary.map((entry) => (
              <li key={entry.id} className={cardClass}>
                <button
                  type="button"
                  className={styles.cardHeader}
                  onClick={() => {
                    if (entry.tone) setDetailTone(entry.tone)
                  }}
                  disabled={!entry.tone}
                  aria-label={`View details for ${entry.tone?.title ?? entry.name}`}
                >
                  {entry.imageUrl && (
                    <div className={styles.cardImageContainer}>
                      <img
                        src={entry.imageUrl}
                        alt=""
                        className={styles.cardImage}
                        loading="lazy"
                        draggable={false}
                      />
                    </div>
                  )}
                  <span className={styles.cardInfo}>
                    <span className={styles.cardTitle}>{entry.name}</span>
                    <span className={`label ${styles.cardMeta}`}>
                      {entry.creator} · {entry.kind.toUpperCase()}
                      {entry.toneTitle ? ` · ${entry.toneTitle}` : ''}
                    </span>
                    {entry.tone?.gear && (
                      <span className={`label ${styles.cardCredit}`}>
                        {entry.tone.gear} · {entry.tone.format.toUpperCase()}
                      </span>
                    )}
                  </span>
                </button>

                <div className={styles.cardActions}>
                  <OutlineButton
                    title="Model Details"
                    disabled={!entry.tone}
                    onClick={() => {
                      if (entry.tone) setDetailTone(entry.tone)
                    }}
                    aria-label={`View details for ${entry.tone?.title ?? entry.name}`}
                  >
                    <MixerIcon size={16} />
                  </OutlineButton>
                  <OutlineButton disabled={!target} onClick={() => void reloadFromLibrary(entry)}>
                    LOAD
                  </OutlineButton>
                  <OutlineButton
                    variant="danger"
                    onClick={() => setConfirmDeleteEntry(entry)}
                    aria-label={`Remove ${entry.name} from library`}
                  >
                    <CloseIcon size={16} />
                  </OutlineButton>
                </div>
              </li>
            ))}
          </ul>
          <Pagination page={page} totalPages={libraryTotalPages} onPageChange={setPage} />
        </div>
      )}

      {confirmDeleteEntry && (
        <Dialog
          open={true}
          onClose={() => setConfirmDeleteEntry(null)}
          title="Remove from library"
          width="min(420px, 90vw)"
          zIndex={350}
          mobilePresentation="sheet"
        >
          <p className={styles.hint}>
            Are you sure you want to remove <strong>{confirmDeleteEntry.name}</strong> from your
            library? This will delete the cached file and cannot be undone.
          </p>
          <div style={{ display: 'flex', gap: 8, justifyContent: 'flex-end', marginTop: 16 }}>
            <HardwareButton
              label="Cancel"
              onClick={() => setConfirmDeleteEntry(null)}
            ></HardwareButton>
            <HardwareButton
              label="Remove"
              variant="danger"
              onClick={() => {
                void Tone3000Library.remove(confirmDeleteEntry.id)
                setConfirmDeleteEntry(null)
              }}
            ></HardwareButton>
          </div>
        </Dialog>
      )}

      {detailTone && (
        <NamModelDetails
          open={!!detailTone}
          onClose={() => setDetailTone(null)}
          zIndex={340}
          kindLabel={GEAR_LABELS[gear] ?? gear}
          loadedName={null}
          entry={
            {
              id: `tone3000:${slot}:${detailTone.id}`,
              kind: slot,
              name: detailTone.title,
              creator: detailTone.user.username,
              sourceUrl: detailTone.url,
              toneTitle: detailTone.title,
              imageUrl: detailTone.images?.[0] ?? null,
              importedAt: Date.now(),
              tone: {
                id: detailTone.id,
                title: detailTone.title,
                description: detailTone.description,
                gear: detailTone.gear,
                format: detailTone.format,
                license: detailTone.license,
                images: detailTone.images ?? null,
                sizes: detailTone.sizes ?? [],
                makes:
                  Array.isArray(detailTone.makes) &&
                  detailTone.makes.length > 0 &&
                  typeof (detailTone.makes[0] as unknown) === 'string'
                    ? (detailTone.makes as unknown as string[])
                    : (((detailTone.makes as unknown as { name: string }[] | undefined) ?? []).map(
                        (m) => m.name,
                      ) as string[]),
                tags:
                  Array.isArray(detailTone.tags) &&
                  detailTone.tags.length > 0 &&
                  typeof (detailTone.tags[0] as unknown) === 'string'
                    ? (detailTone.tags as unknown as string[])
                    : (((detailTone.tags as unknown as { name: string }[] | undefined) ?? []).map(
                        (t) => t.name,
                      ) as string[]),
                downloads_count: detailTone.downloads_count,
                favorites_count: detailTone.favorites_count,
                models_count: detailTone.models_count,
                user: detailTone.user,
                created_at: detailTone.created_at ?? null,
                url: detailTone.url,
              },
              model: null,
            } as Tone3000LibraryEntry
          }
          slot={slot}
          blockId={browser.target?.blockId ?? null}
          loadTarget={target}
          audioContext={context}
        />
      )}

      <footer className={styles.footerWrapper}>
        <div className={styles.footer}>
          <span className={`label ${styles.footerText}`}>
            Neural Amp Modeler Models &amp; IRs · Powered by
          </span>
          <a
            href="https://www.tone3000.com"
            target="_blank"
            rel="noreferrer"
            className={styles.footerBrand}
            aria-label="TONE3000 (opens tone3000.com)"
          >
            <img src={tone3000Logo} alt="TONE3000" className={styles.footerLogo} height={16} />
          </a>
        </div>
      </footer>
    </Dialog>
  )
}
