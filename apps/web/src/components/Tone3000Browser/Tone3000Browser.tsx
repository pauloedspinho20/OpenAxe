import { useEffect, useState } from 'react'
import { useTone3000Auth } from '../../tone3000/authStore'
import { useTone3000Browser, type BrowserPick } from '../../tone3000/browserStore'
import { Tone3000Library, useTone3000Library } from '../../tone3000/library'
import type { Tone3000LibraryEntry } from '../../tone3000/library'
import { apiListCreatedTones, apiListFavoritedTones } from '../../tone3000/client'
import { CATALOG_PAGE_SIZE, catalogPage, searchCatalog } from '../../tone3000/searchCatalog'
import type { BlockLoadTarget } from '../../tone3000/importService'
import type { Gear, SimilarModelMatch, Tone } from '../../tone3000/types'
import { formatSimilarityPercent } from '../../tone3000/audioPrep'
import { AudioSearchPanel, type AudioSearchResult } from './AudioSearchPanel'
import type { Tone3000ToneSnapshot } from '../../tone3000/library'
import type { GraphRig } from '../../engine/GraphRig'
import {
  ensureToneModel,
  listToneModels,
  pickToneModel,
  toneSnapshot,
} from '../../tone3000/importTone'
import { bulkDownloadToneModels } from '../../tone3000/bulkDownload'
import {
  importAccountTones,
  inferSlot,
  type AccountImportProgress,
  type AccountImportScope,
} from '../../tone3000/accountImport'
import { accountImportLoading } from '../../tone3000/importLoading'
import { NamModelDetails } from '../grid/NamModelDetails/NamModelDetails'
import { useIsMobile } from '../../hooks/useViewport'
import {
  ButtonGroup,
  CaptureIcon,
  Dialog,
  HardwareButton,
  HelpIcon,
  InputField,
  MixerIcon,
  OutlineButton,
  Pagination,
  Select,
  Spinner,
} from '@openaxe/ui'
import { startTour } from '../../onboarding/tourRunner'
import tone3000Logo from '../../assets/tone3000/tone3000-logo.svg'
import { PicksShelves, PicksToolbar } from './PicksShelves'
import { CardImage } from './CardImage'
import { groupLibraryByTone } from '../../tone3000/libraryGroups'
import type { LibraryGroup } from '../../tone3000/libraryGroups'
import styles from './Tone3000Browser.module.css'
import { CloseIcon } from '../../../../../packages/ui/src/icons/GeneraIcons'

interface Props {
  /** Loads an imported model/IR into the target Amp/Cab block (null = engine off). */
  target: BlockLoadTarget | null
  context: AudioContext | null
  /** The live rig: the details of the tone the block plays show that block's controls. */
  rig?: GraphRig | null
}

type Scope = 'browse' | 'library' | 'favorites' | 'created'
type ViewMode = 'list' | 'cards'

interface SearchState {
  query: string
  sort: 'trending' | 'newest' | 'oldest' | 'downloads-all-time' | 'best-match'
}

const DEFAULT_SEARCH: SearchState = { query: '', sort: 'trending' }
const NOT_AUTHENTICATED = 'Not authenticated'

const GEAR_LABELS: Record<Tone['gear'], string> = {
  amp: 'AMP MODEL',
  'amp-cab': 'AMP+CAB MODEL',
  pedal: 'PEDAL MODEL',
  outboard: 'OUTBOARD MODEL',
  space: 'SPACE MODEL',
  cab: 'CAB IR',
}

/** The types the catalog of everything can be narrowed to. */
const GEAR_FILTERS: readonly { value: Gear; label: string }[] = [
  { value: 'amp', label: 'Amps' },
  { value: 'amp-cab', label: 'Amp+Cabs' },
  { value: 'pedal', label: 'Pedals' },
  { value: 'outboard', label: 'Outboard' },
  { value: 'space', label: 'Spaces' },
  { value: 'cab', label: 'Cab IRs' },
]

/** Files without tone data only say whether they are a model or an IR. */
const isOfGear = (group: LibraryGroup, gear: Gear) =>
  group.tone ? group.tone.gear === gear : gear === 'cab' && group.latest.kind === 'ir'

function matchesQuery(text: string, query: string): boolean {
  return !query || text.toLowerCase().includes(query.trim().toLowerCase())
}

export function Tone3000Browser({ target, context, rig = null }: Props) {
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
  const [totalPages, setTotalPages] = useState(0)
  const [page, setPage] = useState(1)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [needsConnect, setNeedsConnect] = useState(false)
  const [importError, setImportError] = useState<string | null>(null)
  // A finished download/import that went fine: shown green, not as an error.
  const [importNotice, setImportNotice] = useState<string | null>(null)
  /** Lowercase catalog username set by a picks shelf's "See all" (#535). */
  const [creatorFilter, setCreatorFilter] = useState('')
  /** User chose "Browse full catalog" over the curated picks (#535). */
  const [showAll, setShowAll] = useState(false)
  const [detailTone, setDetailTone] = useState<Tone | Tone3000ToneSnapshot | null>(null)
  const [quickDownloadingToneId, setQuickDownloadingToneId] = useState<number | null>(null)
  const [accountScope, setAccountScope] = useState<AccountImportScope>('all')
  /** The account import that is running, and whether Cancel was pressed. */
  const [accountImport, setAccountImport] = useState<{
    abort: AbortController
    stopping: boolean
  } | null>(null)
  const [accountProgress, setAccountProgress] = useState<AccountImportProgress | null>(null)
  const [confirmDeleteGroup, setConfirmDeleteGroup] = useState<LibraryGroup | null>(null)
  const [audioSearchOpen, setAudioSearchOpen] = useState(false)
  const [audioResult, setAudioResult] = useState<AudioSearchResult | null>(null)

  // The catalog of everything, opened from Settings: on all types, or the one chosen in it.
  const isCatalog = browser.previewGear === 'all'
  const [gearFilter, setGearFilter] = useState<Gear | 'all'>('all')
  const askedGear = (browser.target ?? browser.pick)?.gear ?? browser.previewGear
  const shownGear = isCatalog ? gearFilter : askedGear
  /** The one type on show; null for every type. */
  const gear: Gear | null = shownGear === 'all' ? null : shownGear
  const ofKind = gear ? GEAR_LABELS[gear] : 'every type'

  // Asked for a capture by something else: start on its search. Set while rendering, so the
  // picks of an empty search are never fetched first.
  const [seededPick, setSeededPick] = useState<BrowserPick | null>(null)
  if (browser.pick !== seededPick) {
    setSeededPick(browser.pick)
    if (browser.pick) {
      setSearch({ query: browser.pick.query, sort: 'best-match' })
      setDebouncedQuery(browser.pick.query)
    }
  }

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

  useEffect(() => {
    setPage(1)
  }, [scope, gearFilter])

  // Curated startup view (#535): ALL tab with no query and no filters. Any
  // typed query or filter leaves it immediately, so nothing is ever blocked.
  const isAudioSearchActive = scope === 'browse' && audioResult !== null
  const isPicksView =
    scope === 'browse' &&
    !isCatalog &&
    !showAll &&
    !search.query &&
    !debouncedQuery &&
    search.sort === 'trending' &&
    !creatorFilter &&
    !audioResult

  // After connecting, let the shelves remount and fetch again.
  useEffect(() => {
    if (auth.status === 'connected') setNeedsConnect(false)
  }, [auth.status])

  // When opened via Looper or CAPTURE with a pre-decoded clip, open Search by Audio immediately.
  useEffect(() => {
    if (browser.open && browser.seedAudio) {
      setScope('browse')
      setAudioSearchOpen(true)
    }
  }, [browser.open, browser.seedAudio])

  // The search itself, keyed on the settled filters. Re-runs after connect
  // (auth.status in deps) for the lazy-auth flow. Browse, Favorites, and
  // Created share this effect - all three are paginated Tone lists, just
  // from different endpoints, and Favorites/Created skip the free-text and
  // sort filters, which only the search endpoint supports.
  useEffect(() => {
    if (scope === 'library' || !browser.open || !askedGear) return
    // The picks view loads its own shelves; audio search supplies its own ranked matches.
    if (isPicksView || isAudioSearchActive) return
    // A typed query is still inside its debounce window: wait for it to settle
    // instead of firing a stale-query request first (#535 brand chips/typing).
    if (search.query !== debouncedQuery) return
    let cancelled = false
    setLoading(true)
    setError(null)
    const ofGear = gear ? { gear } : {}
    const request =
      scope === 'favorites'
        ? catalogPage(page, (at) => apiListFavoritedTones({ ...at, ...ofGear }))
        : scope === 'created'
          ? catalogPage(page, (at) => apiListCreatedTones({ ...at, ...ofGear }))
          : searchCatalog(gear, page, {
              query: debouncedQuery,
              sort: search.sort,
              ...(creatorFilter ? { creators: [creatorFilter] } : {}),
            })
    request
      .then((res) => {
        if (cancelled) return
        setTones(res.data)
        setTotalPages(res.totalPages)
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
    browser.pick,
    browser.previewGear,
    gear,
    search.sort,
    creatorFilter,
    isPicksView,
    isAudioSearchActive,
    search.query,
    auth.status,
  ])

  const handBack = (entry: Tone3000LibraryEntry) => {
    // Closed while the file was downloading, and maybe opened again for something else.
    if (useTone3000Browser.getState().pick !== browser.pick) return
    browser.pick?.onPick(entry)
    close()
  }

  const reloadFromLibrary = async (entry: Tone3000LibraryEntry) => {
    if (browser.pick) return handBack(entry)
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

  // The tone the target block is playing now, matched through its library entry.
  const loadedInTarget = target?.getLoaded?.() ?? null
  const loadedEntry = loadedInTarget
    ? (library.find((e) => e.id === loadedInTarget.id) ?? null)
    : null
  const loadedSourceUrl = loadedEntry?.sourceUrl ?? null
  const detailIsLoaded = detailTone !== null && loadedSourceUrl === detailTone.url

  const slot: 'model' | 'ir' =
    (browser.target ?? browser.pick)?.slot ?? (gear === 'cab' ? 'ir' : 'model')
  /** What a tone's files are. Only the catalog of everything shows both kinds. */
  const slotOf = (tone: Pick<Tone, 'format' | 'gear'>) => (isCatalog ? inferSlot(tone) : slot)

  const handleQuickDownloadAll = async (tone: Tone) => {
    setQuickDownloadingToneId(tone.id)
    setImportError(null)
    setImportNotice(null)
    try {
      const models = await listToneModels(tone.id)
      const result = await bulkDownloadToneModels({ tone, models, slot: slotOf(tone) })
      if (result.failed > 0) {
        setImportError(
          `Download: ${result.ok} ok, ${result.skipped} skipped, ${result.failed} failed. ${result.errors.join('; ')}`,
        )
      } else if (result.ok > 0 || result.skipped > 0) {
        setImportNotice(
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

  const handleQuickUse = async (tone: Tone) => {
    setQuickDownloadingToneId(tone.id)
    setImportError(null)
    try {
      const model = pickToneModel(await listToneModels(tone.id))
      if (!model) throw new Error('this tone has no files')
      handBack(await ensureToneModel(tone, model, slot))
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err)
      if (message === NOT_AUTHENTICATED) setNeedsConnect(true)
      else setImportError(`Download failed: ${message}`)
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
    setImportError(null)
    setImportNotice(null)
    const abort = new AbortController()
    setAccountImport({ abort, stopping: false })
    try {
      const result = await importAccountTones({
        scope: accountScope,
        onProgress: setAccountProgress,
        signal: abort.signal,
      })
      await Tone3000Library.refresh()
      if (abort.signal.aborted) {
        setImportNotice(
          `Import stopped: ${result.ok} downloaded, ${result.skipped} already cached.`,
        )
      } else if (result.tones === 0) {
        setImportError('No tones found for that scope in your Tone3000 account.')
      } else if (result.failed > 0) {
        setImportError(
          `Import: ${result.ok} downloaded, ${result.skipped} already cached, ${result.failed} failed. ${result.errors.slice(0, 3).join('; ')}${result.errors.length > 3 ? '' : ''}`,
        )
      } else {
        setImportNotice(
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
    } finally {
      setAccountProgress(null)
      setAccountImport(null)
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
    setTotalPages(0)
    setGearFilter('all')
    setPage(1)
    setError(null)
    setNeedsConnect(false)
    setImportError(null)
    setImportNotice(null)
    setDetailTone(null)
    setQuickDownloadingToneId(null)
    setAudioSearchOpen(false)
    setAudioResult(null)
  }

  if (!browser.open || !askedGear) return null

  const isBrowseOnly = browser.target === null && browser.pick === null
  const listClass = viewMode === 'cards' ? styles.cardsGrid : styles.list
  const cardClass = `${styles.card} ${viewMode === 'cards' ? styles.cardVertical : ''}`
  // One card per tone, like the ALL tab; the details dialog lists its files.
  const libraryGroups = isCatalog
    ? groupLibraryByTone(library).filter((g) => !gear || isOfGear(g, gear))
    : groupLibraryByTone(library.filter((e) => e.kind === slot))
  const filteredLibrary = libraryGroups.filter(
    (g) =>
      matchesQuery(g.title, search.query) ||
      matchesQuery(g.creator, search.query) ||
      g.entries.some((e) => matchesQuery(e.name, search.query)),
  )
  const libraryTotalPages = Math.ceil(filteredLibrary.length / CATALOG_PAGE_SIZE)
  const pagedLibrary = filteredLibrary.slice(
    (page - 1) * CATALOG_PAGE_SIZE,
    page * CATALOG_PAGE_SIZE,
  )
  const activeFilterCount = (search.sort !== 'trending' ? 1 : 0) + (creatorFilter ? 1 : 0)
  const backToPicks = () => {
    setGearFilter('all')
    setShowAll(false)
    setCreatorFilter('')
    setSearch(DEFAULT_SEARCH)
    setDebouncedQuery('')
    setAudioResult(null)
    setAudioSearchOpen(false)
    setPage(1)
  }
  const showBrowseFilters = scope === 'browse' && (!isMobile || filtersOpen)
  const canSearchByAudio = scope === 'browse' && slot === 'model'

  // Deduplicate similar-model matches by parent tone (keeping the closest matching model).
  const dedupedAudioMatches: SimilarModelMatch[] = audioResult
    ? (() => {
        const seen = new Map<number, SimilarModelMatch>()
        for (const match of audioResult.matches) {
          const prev = seen.get(match.tone.id)
          if (!prev || match.similarity > prev.similarity) {
            seen.set(match.tone.id, match)
          }
        }
        return [...seen.values()].sort((a, b) => b.similarity - a.similarity)
      })()
    : []

  const typeFilter = isCatalog && (
    <Select
      value={gearFilter}
      onChange={(e) => setGearFilter(e.target.value as Gear | 'all')}
      aria-label="Type"
    >
      <option value="all">All types</option>
      {GEAR_FILTERS.map(({ value, label }) => (
        <option key={value} value={value}>
          {label}
        </option>
      ))}
    </Select>
  )

  const renderToneCard = (tone: Tone, className: string, similarity?: number) => {
    const inLibrary = library.some((e) => e.sourceUrl === tone.url)
    const hasCached = hasCachedForTone(tone)
    const isDownloading = quickDownloadingToneId === tone.id
    const isLoaded = loadedSourceUrl !== null && loadedSourceUrl === tone.url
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
              <CardImage key={tone.images[0]} src={tone.images[0]} />
              {similarity !== undefined && (
                <span
                  className={styles.similarityBadge}
                  title={`Tone2Vec cosine similarity: ${similarity.toFixed(3)}`}
                >
                  {formatSimilarityPercent(similarity)} MATCH
                </span>
              )}
              {inLibrary && <span className={styles.inLibraryBadge}>LIBRARY</span>}
            </div>
          ) : (
            <div className={styles.cardImageContainer}>
              <div className={styles.cardImage} />
              {similarity !== undefined && (
                <span
                  className={styles.similarityBadge}
                  title={`Tone2Vec cosine similarity: ${similarity.toFixed(3)}`}
                >
                  {formatSimilarityPercent(similarity)} MATCH
                </span>
              )}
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
          <HardwareButton
            label="Model Details"
            onClick={() => setDetailTone(tone)}
            icon={<MixerIcon size={16} />}
            iconOnly
            aria-label={`View details for ${tone.title}`}
          ></HardwareButton>
          <HardwareButton
            variant={isLoaded ? 'accent' : 'default'}
            loading={isDownloading}
            disabled={hasCached && isBrowseOnly}
            onClick={(e) => {
              e.stopPropagation()
              if (hasCached) void handleQuickLoadFirst(tone)
              else if (browser.pick) void handleQuickUse(tone)
              else void handleQuickDownloadAll(tone)
            }}
            label={
              browser.pick
                ? 'USE'
                : isLoaded
                  ? 'LOADED'
                  : hasCached
                    ? isCatalog
                      ? 'DOWNLOADED'
                      : 'LOAD'
                    : 'DOWNLOAD'
            }
            title={
              browser.pick
                ? 'Use this capture'
                : isLoaded
                  ? 'Loaded in the active block'
                  : hasCached
                    ? isBrowseOnly
                      ? 'In your library. To load it, open the catalog from a block'
                      : 'Load first cached file into active block'
                    : 'Download all files'
            }
          ></HardwareButton>
        </div>
      </li>
    )
  }

  return (
    <Dialog
      open={true}
      onClose={close}
      title={isCatalog || !gear ? 'TONE3000 CATALOG' : `TONE3000 CATALOG · ${GEAR_LABELS[gear]}`}
      width="100%"
      // Above the dialog that asked for the capture.
      zIndex={browser.pick ? 360 : 300}
      loading={
        accountImport &&
        accountImportLoading(accountProgress, {
          stopping: accountImport.stopping,
          onCancel: () => {
            accountImport.abort.abort()
            setAccountImport({ ...accountImport, stopping: true })
          },
        })
      }
      mobilePresentation="fullscreen"
      className={styles.dialog}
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
                label: `LIBRARY (${libraryGroups.length})`,
              },
              { value: 'favorites', label: 'FAVORITES' },
              { value: 'created', label: 'MY MODELS' },
            ]}
          />
          {!isPicksView && (
            <div className={styles.tabsActions}>
              <ButtonGroup
                label="View mode"
                value={viewMode}
                onChange={setViewMode}
                items={[
                  { value: 'cards', label: '▦', ariaLabel: 'Card view', title: 'Card view' },
                  { value: 'list', label: '☰', ariaLabel: 'List view', title: 'List view' },
                ]}
              />
            </div>
          )}
        </div>
      }
      headerActions={
        // On phones the app's Help menu already lists every tour; skip it here to save a row.
        isMobile ? undefined : (
          <HardwareButton
            size="small"
            icon={<HelpIcon size={14} />}
            iconOnly
            label="Tour this dialog"
            title="Tour Tone3000 catalog"
            onClick={() => void startTour('tone3000')}
          />
        )
      }
    >
      {auth.error && <p className={styles.error}>{auth.error}</p>}
      {importError && <p className={styles.error}>{importError}</p>}
      {importNotice && (
        <p className={styles.notice} role="status">
          {importNotice}
        </p>
      )}
      {error && <p className={styles.error}>{error}</p>}

      {scope !== 'library' && (
        <div className={styles.content}>
          <div className={styles.filters} data-tour="t3k-filters">
            <div className={styles.searchRow} data-tour="t3k-search">
              <InputField
                type="text"
                placeholder="Search tones"
                value={search.query}
                onChange={(e) => {
                  const next = e.target.value
                  if (next && audioResult) setAudioResult(null)
                  setSearch((s) => ({ ...s, query: next }))
                }}
                className={`${styles.input} ${styles.searchInput}`}
              />
              {canSearchByAudio && (
                <HardwareButton
                  size="small"
                  icon={<CaptureIcon size={14} />}
                  label={isMobile ? 'Audio' : 'Search by Audio'}
                  active={audioSearchOpen || isAudioSearchActive}
                  ariaExpanded={audioSearchOpen}
                  title="Search by Audio (Tone2Vec): upload a guitar or bass clip to find matching NAM A2 captures"
                  onClick={() => setAudioSearchOpen((v) => !v)}
                />
              )}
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
            {(showBrowseFilters || typeFilter) && (
              <div className={styles.filterRow}>
                {typeFilter}
                {showBrowseFilters && (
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
                )}
              </div>
            )}

            {isPicksView && gear && (
              <PicksToolbar
                gear={gear}
                onBrand={(brand) => setSearch((x) => ({ ...x, query: brand }))}
                onBrowseAll={() => setShowAll(true)}
              />
            )}
          </div>

          {canSearchByAudio && audioSearchOpen && (
            <AudioSearchPanel
              gear={gear}
              context={context}
              seedClip={browser.seedAudio}
              onResults={(result) => {
                setAudioResult(result)
                setAudioSearchOpen(false)
                setNeedsConnect(false)
                setError(null)
              }}
              onNeedsConnect={() => setNeedsConnect(true)}
              onClose={() => {
                setAudioSearchOpen(false)
                browser.clearSeedAudio()
              }}
            />
          )}

          {scope === 'favorites' && (
            <p className={styles.hint}>
              Tones you've favorited on tone3000.com - filtered by title, from {ofKind}.
            </p>
          )}

          {scope === 'created' && (
            <p className={styles.hint}>
              Tones you've uploaded to tone3000.com - filtered by title, from {ofKind}.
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

          {scope === 'browse' && !isPicksView && (!isCatalog || audioResult) && (
            <div className={styles.picksBar}>
              {!isCatalog && (
                <OutlineButton onClick={backToPicks} title="Back to Picked by OpenAxe">
                  ← Picks
                </OutlineButton>
              )}
              {audioResult && (
                <span className={`label ${styles.creatorChip}`}>
                  Audio match: {audioResult.filename} ({audioResult.startSec.toFixed(1)}s–
                  {audioResult.endSec.toFixed(1)}s)
                  <button
                    type="button"
                    className={styles.creatorChipClear}
                    onClick={() => setAudioResult(null)}
                    aria-label="Clear audio search"
                  >
                    <CloseIcon size={12} />
                  </button>
                </span>
              )}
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

          {isPicksView && gear ? (
            !needsConnect && (
              <PicksShelves
                gear={gear}
                renderCard={(tone) => renderToneCard(tone, `${styles.card} ${styles.cardVertical}`)}
                onSeeAll={(username) => {
                  setCreatorFilter(username)
                  setPage(1)
                }}
                onNeedsConnect={() => setNeedsConnect(true)}
              />
            )
          ) : isAudioSearchActive ? (
            <>
              {dedupedAudioMatches.length === 0 ? (
                <div className={styles.empty} role="status">
                  <p className={styles.emptyTitle}>No matching tones found</p>
                  <p className={styles.hint}>
                    Try a cleaner isolated guitar or bass clip, or adjust the selected region.
                  </p>
                  <OutlineButton onClick={() => setAudioSearchOpen(true)}>
                    Try another clip
                  </OutlineButton>
                </div>
              ) : (
                <ul className={listClass} data-tour="t3k-results">
                  {dedupedAudioMatches.map((match) =>
                    renderToneCard(match.tone, cardClass, match.similarity),
                  )}
                </ul>
              )}
            </>
          ) : loading ? (
            <div className={styles.loadingWrapper} aria-busy="true" aria-live="polite">
              <Spinner size="large" label="Loading tones" />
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
                      ? `Favorite ${gear ? `${GEAR_LABELS[gear].toLowerCase()}s` : 'tones'} on tone3000.com and they will show up here.`
                      : scope === 'created'
                        ? `Tones you upload to tone3000.com appear here${gear ? ` for ${GEAR_LABELS[gear].toLowerCase()}s` : ''}.`
                        : 'Try different words or fewer filters.'}
                  </p>
                  {scope === 'browse' ? (
                    <OutlineButton onClick={backToPicks}>
                      {isCatalog ? 'Clear the search' : 'Back to Picks'}
                    </OutlineButton>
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
            >
              <option value="all">All</option>
              <option value="downloaded">Downloaded</option>
              <option value="favorited">Favorited</option>
              <option value="created">My models</option>
            </Select>
            <HardwareButton
              label="IMPORT FROM TONE3000"
              disabled={auth.status !== 'connected'}
              onClick={() => void handleAccountImport()}
            />
            {auth.status !== 'connected' && (
              <OutlineButton onClick={() => void auth.connect()}>Connect Tone3000</OutlineButton>
            )}
          </div>
          <div className={styles.filters}>
            {typeFilter}
            <InputField
              type="text"
              placeholder="Filter your library"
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
                label={isCatalog ? 'Browse the catalog' : 'Browse Picked by OpenAxe'}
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
            {pagedLibrary.map((group) => {
              const { latest } = group
              const fileCount = group.entries.length
              const openDetails = () => {
                if (group.tone) setDetailTone(group.tone)
              }
              return (
                <li key={group.key} className={cardClass}>
                  <button
                    type="button"
                    className={styles.cardHeader}
                    onClick={openDetails}
                    disabled={!group.tone}
                    aria-label={`View details for ${group.title}`}
                  >
                    <div className={styles.cardImageContainer}>
                      {group.imageUrl ? (
                        <CardImage key={group.imageUrl} src={group.imageUrl} />
                      ) : (
                        <div className={styles.cardImage} />
                      )}
                    </div>
                    <span className={styles.cardInfo}>
                      <span className={styles.cardTitle}>{group.title}</span>
                      <span className={`label ${styles.cardMeta}`}>
                        {group.tone
                          ? `${group.tone.gear} · ${group.tone.format.toUpperCase()} · `
                          : ''}
                        {fileCount} {fileCount === 1 ? 'file' : 'files'}
                      </span>
                      <span className={`label ${styles.cardCredit}`}>
                        {group.key.startsWith('file:')
                          ? group.creator
                          : `Captured by ${group.creator}`}
                      </span>
                    </span>
                  </button>

                  <div className={styles.cardActions}>
                    <OutlineButton
                      title="Model Details"
                      disabled={!group.tone}
                      onClick={openDetails}
                      aria-label={`View details for ${group.title}`}
                    >
                      <MixerIcon size={16} />
                    </OutlineButton>
                    {!isCatalog && (
                      <OutlineButton
                        disabled={!target && !browser.pick}
                        onClick={() => void reloadFromLibrary(latest)}
                        title={
                          fileCount > 1
                            ? `Load ${latest.name} (latest download) - open details for the others`
                            : `Load ${latest.name}`
                        }
                      >
                        {browser.pick ? 'USE' : 'LOAD'}
                      </OutlineButton>
                    )}
                    <OutlineButton
                      variant="danger"
                      onClick={() => setConfirmDeleteGroup(group)}
                      aria-label={`Remove ${group.title} from library`}
                    >
                      <CloseIcon size={16} />
                    </OutlineButton>
                  </div>
                </li>
              )
            })}
          </ul>
          <Pagination page={page} totalPages={libraryTotalPages} onPageChange={setPage} />
        </div>
      )}

      {confirmDeleteGroup && (
        <Dialog
          open={true}
          onClose={() => setConfirmDeleteGroup(null)}
          title="Remove from library"
          width="min(420px, 90vw)"
          zIndex={browser.pick ? 390 : 350}
          mobilePresentation="sheet"
        >
          <p className={styles.hint}>
            Are you sure you want to remove <strong>{confirmDeleteGroup.title}</strong> from your
            library?{' '}
            {confirmDeleteGroup.entries.length > 1
              ? `This will delete its ${confirmDeleteGroup.entries.length} cached files`
              : 'This will delete the cached file'}{' '}
            and cannot be undone.
          </p>
          <div style={{ display: 'flex', gap: 8, justifyContent: 'flex-end', marginTop: 16 }}>
            <HardwareButton
              label="Cancel"
              onClick={() => setConfirmDeleteGroup(null)}
            ></HardwareButton>
            <HardwareButton
              label="Remove"
              variant="danger"
              onClick={() => {
                const ids = confirmDeleteGroup.entries.map((e) => e.id)
                void (async () => {
                  for (const id of ids) await Tone3000Library.remove(id)
                })()
                setConfirmDeleteGroup(null)
              }}
            ></HardwareButton>
          </div>
        </Dialog>
      )}

      {detailTone && (
        // When the block plays this tone, the same dialog as the block's own details:
        // its library entry (so the variant reads Loaded) and its live controls.
        <NamModelDetails
          open={!!detailTone}
          onClose={() => setDetailTone(null)}
          onLoaded={close}
          onSelectTone={(nextTone) => setDetailTone(nextTone)}
          zIndex={browser.pick ? 380 : 340}
          onUse={browser.pick ? handBack : undefined}
          kindLabel={GEAR_LABELS[gear ?? detailTone.gear]}
          loadedName={detailIsLoaded ? (loadedInTarget?.name ?? null) : null}
          entry={
            detailIsLoaded && loadedEntry
              ? loadedEntry
              : ({
                  id: `tone3000:${slotOf(detailTone)}:${detailTone.id}`,
                  kind: slotOf(detailTone),
                  name: detailTone.title,
                  creator: detailTone.user.username,
                  sourceUrl: detailTone.url,
                  toneTitle: detailTone.title,
                  imageUrl: detailTone.images?.[0] ?? null,
                  importedAt: Date.now(),
                  tone: toneSnapshot(detailTone),
                  model: null,
                } as Tone3000LibraryEntry)
          }
          slot={slotOf(detailTone)}
          blockId={browser.target?.blockId ?? null}
          block={
            detailIsLoaded && browser.target && rig ? rig.getBlock(browser.target.blockId) : null
          }
          rig={detailIsLoaded ? rig : null}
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
