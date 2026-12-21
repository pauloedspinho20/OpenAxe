import { lazy, Suspense, useEffect, useMemo, useRef, useState } from 'react'
import {
  ButtonGroup,
  Drawer,
  HardwareButton,
  InputField,
  PlusIcon,
  Select,
  Stepper,
} from '@openaxe/ui'

import { AUDIO_ACCEPT, formatTime } from './decode'
import { LinkGlyph, NoteGlyph, SpotifyGlyph, TabGlyph, YouTubeGlyph } from './icons'
import { AddEmbedForm } from './AddEmbedForm'
import { EmbedView } from './EmbedView'
import { allTags, isImportable, matches, parseTags, sortItems, STATUSES } from './library'
import styles from './MediaCenter.module.css'
import { newMediaId, SCORE_EXTENSIONS, type LearnStatus, type MediaItem } from './mediaDb'
import { useMediaStore } from './mediaStore'
import {
  kindForMediaView,
  mediaViewForKind,
  pickResumeItem,
  readLastOpened,
  THEORY_TAG,
  writeLastOpened,
  type MediaViewId,
} from './mediaViews'
import { PACK_EXTENSION } from './practicePack'
import { SetBar, SetListsPanel } from './SetListsPanel'
import { PracticeControls, TransportButtons } from './TransportBar'
import { useNarrowViewport } from './useMediaQuery'
import { useIsMobile } from '../hooks/useViewport'
import { NewSongForm } from './tabs/NewSongForm'
import { createBlankSong } from './tabs/newSong'
import { syncedScoreSections } from './tabs/sync'
import { ToneLink, tonePresetNames, useToneFollower } from './ToneLink'
import { START_KEY, type ToneSection } from './tone'
import { WorkspacePopover, useRovingToolbar } from './tabs/WorkspaceControls'
import * as I from './tabs/tabIcons'
import tabStyles from './tabs/TabWorkspace.module.css'
import { Waveform } from './Waveform'
import { PlayerVisualStage } from './turntable/PlayerVisualStage'
import { GeneratedCleanup } from './theory/GeneratedCleanup'
import { TheoryView } from './theory/TheoryView'
import { useStudioStore } from '../studio/studioStore'
import { useTempoStore } from '../state/tempoStore'
import { StarIcon, StarOutlineIcon } from '../../../../packages/ui/src/icons/GeneraIcons'

// alphaTab is large; only load it when a score is opened.
const TabWorkspace = lazy(() => import('./tabs/TabWorkspace'))

interface MediaCenterProps {
  /** Which top-level media view is displayed: Theory, Tabs, or Player. */
  view?: MediaViewId
  /** Whether this media pane is currently active in the shell. */
  active?: boolean | undefined
  /** Request switching to another media view (e.g. Theory -> Tabs on Study, or cross-kind open). */
  onSelectView?: (view: MediaViewId) => void
  /** One-click bridge to open STUDIO after importing an audio or tab item (#701 M6). */
  onSendToStudio?: (() => void) | undefined
}

export function MediaCenter({
  view = 'tabs',
  active: viewActive = true,
  onSelectView,
  onSendToStudio,
}: MediaCenterProps = {}) {
  const items = useMediaStore((s) => s.items)
  const activeId = useMediaStore((s) => s.activeId)
  const playing = useMediaStore((s) => s.playing)
  const error = useMediaStore((s) => s.error)
  const hasTransport = useMediaStore((s) => s.transport !== null)
  const [setsOpen, setSetsOpen] = useState(false)
  // Last item opened in each media view, so switching back resumes it.
  const lastItems = useRef<Partial<Record<MediaViewId, string>>>({})
  const prevViewRef = useRef<MediaViewId>(view)
  const prevActiveIdRef = useRef<string | null>(activeId)
  const [query, setQuery] = useState('')
  const [favorites, setFavorites] = useState(false)
  const [status, setStatus] = useState<LearnStatus | null>(null)
  const [tag, setTag] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [dragOver, setDragOver] = useState(false)
  const [newOpen, setNewOpen] = useState(false)
  const [addUrlOpen, setAddUrlOpen] = useState(false)
  const fileRef = useRef<HTMLInputElement | null>(null)
  const folderRef = useRef<HTMLInputElement | null>(null)
  const notice = useMediaStore((s) => s.notice)
  const libraryLoaded = useMediaStore((s) => s.libraryLoaded)
  // A blank song made for an empty TABS library opens in edit mode.
  const [editOnOpen, setEditOnOpen] = useState<string | null>(null)
  const creatingBlank = useRef(false)

  const visible = useMemo(
    () =>
      setsOpen && view !== 'theory'
        ? []
        : sortItems(
            items.filter((i) =>
              matches(i, {
                kind: kindForMediaView(view),
                favorites,
                status,
                tag: view === 'theory' ? THEORY_TAG : tag,
                query,
              }),
            ),
          ),
    [items, view, setsOpen, query, favorites, status, tag],
  )
  const tags = useMemo(() => allTags(items), [items])

  const active = items.find((i) => i.id === activeId) ?? null

  useEffect(() => {
    const prev = prevViewRef.current
    if (prev === view) return
    prevViewRef.current = view
    setSetsOpen(false)
    setNewOpen(false)
    setAddUrlOpen(false)
    const s = useMediaStore.getState()
    const cur = s.items.find((i) => i.id === s.activeId) ?? null
    if (view === 'theory') {
      if (s.playing) void s.pause()
      if (cur && prev !== 'theory' && cur.kind === kindForMediaView(prev)) {
        lastItems.current[prev] = cur.id
      }
      if (s.activeId) void s.close()
      return
    }
    const targetKind = kindForMediaView(view)
    if (cur && cur.kind === targetKind) {
      lastItems.current[view] = cur.id
      return
    }
    if (s.playing) void s.pause()
    if (cur && prev !== 'theory' && cur.kind === kindForMediaView(prev)) {
      lastItems.current[prev] = cur.id
    }
    const resume = lastItems.current[view]
    if (resume && s.items.some((i) => i.id === resume)) void s.open(resume)
    else if (s.activeId) void s.close()
  }, [view])

  // An item opened from elsewhere (a set, the dock) switches to its matching view.
  useEffect(() => {
    const prevId = prevActiveIdRef.current
    prevActiveIdRef.current = activeId
    if (activeId === prevId) return
    if (viewActive && active && view !== 'theory' && kindForMediaView(view) !== active.kind) {
      const target = mediaViewForKind(active.kind)
      lastItems.current[target] = active.id
      setSetsOpen(false)
      onSelectView?.(target)
    }
  }, [activeId, active, viewActive, view, onSelectView])

  // Remember the last item of each kind across reloads.
  useEffect(() => {
    if (active) writeLastOpened(active.kind, active.id)
  }, [active])

  // TABS and PLAYER never sit on their empty screen when there's something to show:
  // resume the last item opened (this session, then a previous one), else the first
  // in the library. An empty TABS library gets a blank song, opened in edit mode.
  useEffect(() => {
    if (!viewActive || !libraryLoaded || view === 'theory' || newOpen || addUrlOpen) return
    const s = useMediaStore.getState()
    // While a blank song is being made, its import lands in `items` first: leave
    // opening it (in edit mode) to the creation below.
    if (s.activeId || creatingBlank.current) return
    const kind = kindForMediaView(view)
    const pick = pickResumeItem(sortItems(s.items), kind, [
      lastItems.current[view],
      readLastOpened(kind),
    ])
    if (pick) {
      lastItems.current[view] = pick.id
      void s.open(pick.id)
      return
    }
    if (view !== 'tabs') return
    creatingBlank.current = true
    void createBlankSong()
      .then((item) => {
        if (!item || useMediaStore.getState().activeId) return
        lastItems.current.tabs = item.id
        setEditOnOpen(item.id)
        return useMediaStore.getState().open(item.id)
      })
      .finally(() => {
        creatingBlank.current = false
      })
  }, [view, viewActive, libraryLoaded, items, activeId, newOpen, addUrlOpen])

  const isNarrow = useNarrowViewport('(max-width: 920px)')
  const isMobile = useIsMobile()
  const focusMode = view !== 'theory' && active !== null && active.kind === kindForMediaView(view)
  const [libraryOpen, setLibraryOpen] = useState(true)
  // THEORY's own library toggle: docked beside it when wide, a drawer (closed at first) when narrow.
  const [theoryLibrary, setTheoryLibrary] = useState(() => !isNarrow)
  const [lastActive, setLastActive] = useState<string | null>(null)
  const [lastFocusMode, setLastFocusMode] = useState(focusMode)
  if (focusMode !== lastFocusMode || activeId !== lastActive) {
    if (focusMode !== lastFocusMode) {
      setLastFocusMode(focusMode)
      // Opening or resuming an item on a narrow screen should land directly on the workspace
      // instead of leaving the mobile library overlay drawer covering the view and tab bar.
      if (focusMode && isNarrow) setLibraryOpen(false)
      else if (!focusMode) setLibraryOpen(true)
    }
    if (activeId !== lastActive) {
      setLastActive(activeId)
      // Selecting a song must not collapse the desktop library; only re-open when
      // leaving focusMode (the library is the whole screen then).
      if (!focusMode) setLibraryOpen(true)
    }
  }
  const showLibrary =
    view === 'theory'
      ? theoryLibrary
      : focusMode
        ? libraryOpen
        : !(isNarrow && (newOpen || addUrlOpen))
  const libraryAsDrawer = (view === 'theory' || focusMode) && isNarrow && showLibrary
  const closeLibrary = () => (view === 'theory' ? setTheoryLibrary(false) : setLibraryOpen(false))
  const tabHandlesLibrary = view === 'tabs' && active?.kind === 'score' && !newOpen
  const childHandlesLibrary = view === 'theory' || tabHandlesLibrary

  const importFiles = async (files: FileList | File[]) => {
    if (!files.length) return
    setBusy(true)
    try {
      const added = await useMediaStore.getState().importFiles(files)
      if (added[0]) {
        const target = mediaViewForKind(added[0].kind)
        lastItems.current[target] = added[0].id
        void useMediaStore.getState().open(added[0].id)
        if (isNarrow) setLibraryOpen(false)
        if (target !== view) onSelectView?.(target)
      }
    } finally {
      setBusy(false)
    }
  }

  const targetKind = kindForMediaView(view)
  const hasViewItems =
    view === 'theory'
      ? items.some((i) => i.kind === 'score' && (i.tags ?? []).includes(THEORY_TAG))
      : items.some((i) => i.kind === targetKind)

  const fileAccept =
    view === 'player'
      ? `${AUDIO_ACCEPT},${PACK_EXTENSION},${SCORE_EXTENSIONS.join(',')}`
      : `${SCORE_EXTENSIONS.join(',')},${PACK_EXTENSION},${AUDIO_ACCEPT}`

  const sidebarNode = (
    <Drawer
      open
      side="left"
      overlay={libraryAsDrawer}
      active={viewActive}
      showHeader={libraryAsDrawer}
      title="Library"
      icon={<I.LibraryIcon size={15} />}
      width="min(320px, 88vw)"
      className={libraryAsDrawer ? undefined : styles.sidebar}
      onClose={closeLibrary}
    >
      {view !== 'theory' && (
        <div className={styles.sideActions} data-tour="media-import">
          <HardwareButton
            size="small"
            label={busy ? 'Importing' : 'Import'}
            disabled={busy}
            onClick={() => fileRef.current?.click()}
          />
          {!isMobile && (
            <HardwareButton
              size="small"
              label="Import folder"
              disabled={busy}
              title={
                view === 'player'
                  ? 'Import every audio file in a folder (duplicates are skipped)'
                  : 'Import every tab and audio file in a folder (duplicates are skipped)'
              }
              onClick={() => folderRef.current?.click()}
            />
          )}
          {view === 'tabs' && (
            <HardwareButton
              size="small"
              label="New song"
              icon={<PlusIcon />}
              iconOnly={!isMobile}
              active={newOpen}
              title="Start a new song from scratch"
              onClick={() => {
                setNewOpen((v) => !v)
                if (isNarrow && focusMode) setLibraryOpen(false)
              }}
            />
          )}
          {view === 'player' && (
            <HardwareButton
              size="small"
              label="Add URL"
              icon={<LinkGlyph size={14} />}
              active={addUrlOpen}
              title="Add a YouTube or Spotify URL"
              onClick={() => {
                setAddUrlOpen((v) => !v)
                if (isNarrow && focusMode) setLibraryOpen(false)
              }}
            />
          )}

          <input
            ref={(el) => {
              folderRef.current = el
              // Not in React's typings; lets the picker choose a folder.
              el?.setAttribute('webkitdirectory', '')
            }}
            type="file"
            multiple
            hidden
            onChange={(e) => {
              const audioExt = AUDIO_ACCEPT.split(',').filter((x) => x.startsWith('.'))
              const files = [...(e.target.files ?? [])].filter((f) =>
                isImportable(f.name, audioExt, [...SCORE_EXTENSIONS, PACK_EXTENSION]),
              )
              if (files.length) void importFiles(files)
              else
                useMediaStore.setState({
                  notice: 'No audio or tab files were found in that folder.',
                })
              e.target.value = ''
            }}
          />
          <input
            ref={fileRef}
            type="file"
            multiple
            hidden
            accept={fileAccept}
            onChange={(e) => {
              if (e.target.files) void importFiles(e.target.files)
              e.target.value = ''
            }}
          />
        </div>
      )}
      {view !== 'theory' && (
        <ButtonGroup
          mode="tablist"
          label="Library filter"
          stretch
          value={setsOpen ? 'sets' : 'songs'}
          onChange={(v) => setSetsOpen(v === 'sets')}
          items={[
            { value: 'songs', label: view === 'player' ? 'Backing' : 'Tabs' },
            { value: 'sets', label: 'Sets' },
          ]}
        />
      )}
      {setsOpen && view !== 'theory' ? (
        <SetListsPanel />
      ) : (
        <>
          <div className={styles.libFilters} data-tour="media-filters">
            <HardwareButton
              size="small"
              icon={favorites ? <StarIcon /> : <StarOutlineIcon />}
              iconOnly
              label={favorites ? 'Favorites' : 'Add to favorites'}
              active={favorites}
              ariaLabel={favorites ? 'Show all songs' : 'Show favourites only'}
              title={favorites ? 'Showing favourites — click for all' : 'Favourites only'}
              onClick={() => setFavorites((v) => !v)}
            />
            <Select
              value={status ?? ''}
              onChange={(e) => setStatus((e.target.value || null) as LearnStatus | null)}
              aria-label="Filter by status"
            >
              <option value="">Any status</option>
              {STATUSES.map((st) => (
                <option key={st.id} value={st.id}>
                  {st.label}
                </option>
              ))}
            </Select>
            {view === 'theory' && <GeneratedCleanup />}
            {tags.length > 0 && view !== 'theory' && (
              <Select
                value={tag ?? ''}
                onChange={(e) => setTag(e.target.value || null)}
                aria-label="Filter by tag"
              >
                <option value="">Any tag</option>
                {tags.map((t) => (
                  <option key={t} value={t}>
                    #{t}
                  </option>
                ))}
              </Select>
            )}
          </div>
          <InputField
            className={styles.search}
            type="search"
            placeholder="Search · 120 bpm · key:Am"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            aria-label="Search library"
          />
          <ul className={styles.list}>
            {visible.length === 0 &&
              (!hasViewItems && view !== 'theory' && isMobile ? (
                <li className={styles.emptyList}>
                  <div className={styles.mobileEmptyCard}>
                    <p>
                      {view === 'player'
                        ? 'Import backing tracks (mp3, wav, flac) to play along with speed, pitch, and A-B loops.'
                        : 'Import tabs (Guitar Pro, MusicXML, AlphaTex, MIDI) or create one from scratch.'}
                    </p>
                    <div className={styles.mobileEmptyActions}>
                      <HardwareButton
                        variant="accent"
                        fullWidth
                        label="Import files"
                        onClick={() => fileRef.current?.click()}
                      />
                      {view === 'tabs' && (
                        <HardwareButton
                          fullWidth
                          label="New tab song"
                          onClick={() => {
                            setNewOpen(true)
                            if (focusMode) setLibraryOpen(false)
                          }}
                        />
                      )}
                      {view === 'player' && (
                        <HardwareButton
                          fullWidth
                          label="Add YouTube / Spotify URL"
                          onClick={() => {
                            setAddUrlOpen(true)
                            if (focusMode) setLibraryOpen(false)
                          }}
                        />
                      )}
                    </div>
                  </div>
                </li>
              ) : (
                <li className={styles.emptyList}>
                  {!hasViewItems
                    ? view === 'theory'
                      ? 'Generated exercises appear here when you click "Study in tabs".'
                      : view === 'player'
                        ? 'Drop audio files (mp3, wav, flac, ogg, m4a) here.'
                        : 'Drop Guitar Pro, MusicXML, AlphaTex or MIDI files here.'
                    : 'Nothing matches.'}
                </li>
              ))}
            {visible.map((item) => (
              <LibraryRow
                key={item.id}
                item={item}
                active={item.id === activeId}
                playing={playing && item.id === activeId}
                onOpen={() => {
                  if (view === 'theory') {
                    const target = mediaViewForKind(item.kind)
                    lastItems.current[target] = item.id
                    onSelectView?.(target)
                  } else {
                    setAddUrlOpen(false)
                    void useMediaStore.getState().open(item.id)
                  }
                  if (isNarrow) closeLibrary()
                }}
              />
            ))}
          </ul>
        </>
      )}
    </Drawer>
  )

  return (
    <div
      className={`${styles.shell} ${styles.center} ${focusMode ? styles.centerScore : ''} ${!childHandlesLibrary && showLibrary && !libraryAsDrawer ? '' : styles.centerNoLib} ${dragOver ? styles.dragOver : ''} ${view === 'theory' ? styles.centerTheory : ''}`}
      onDragOver={(e) => {
        if (e.dataTransfer.types.includes('Files')) {
          e.preventDefault()
          setDragOver(true)
        }
      }}
      onDragLeave={() => setDragOver(false)}
      onDrop={(e) => {
        e.preventDefault()
        setDragOver(false)
        void importFiles(e.dataTransfer.files)
      }}
    >
      {!childHandlesLibrary && showLibrary && (
        <div data-tour="media-library" style={{ display: 'contents' }}>
          {sidebarNode}
        </div>
      )}

      <section
        className={`${styles.main} ${!focusMode && !newOpen && !addUrlOpen && view !== 'theory' ? styles.mainBrowse : ''}`}
        data-tour="media-stage"
      >
        {view !== 'theory' && <SetBar />}
        {!hasTransport && !(view === 'player' && active?.embed) && (
          <div className={styles.notice}>Power on the audio engine to play tracks and tabs.</div>
        )}
        {notice && (
          <div className={styles.notice} role="status">
            {notice}
            <HardwareButton
              size="small"
              label="Dismiss"
              onClick={() => useMediaStore.setState({ notice: null })}
            />
          </div>
        )}
        {error && (
          <div className={styles.errorNotice} role="alert">
            {error}
            <HardwareButton
              size="small"
              label="Dismiss"
              onClick={() => useMediaStore.setState({ error: null })}
            />
          </div>
        )}
        {view === 'tabs' && newOpen && (
          <NewSongForm
            onDone={(created) => {
              setNewOpen(false)
              if (created && isNarrow) setLibraryOpen(false)
            }}
          />
        )}
        {view === 'player' && addUrlOpen && (
          <AddEmbedForm
            onDone={(created) => {
              setAddUrlOpen(false)
              if (created && isNarrow) setLibraryOpen(false)
            }}
          />
        )}
        {view === 'theory' && (
          <TheoryView
            libraryOpen={theoryLibrary}
            onToggleLibrary={() => setTheoryLibrary((v) => !v)}
            librarySidebar={showLibrary ? sidebarNode : null}
            libraryDocked={showLibrary && !libraryAsDrawer}
            onStudy={(id) => {
              lastItems.current.tabs = id
              if (isNarrow) setLibraryOpen(false)
              onSelectView?.('tabs')
            }}
          />
        )}
        {view !== 'theory' && !focusMode && !newOpen && !addUrlOpen && (
          <EmptyState
            view={view}
            onImport={() => fileRef.current?.click()}
            onNewSong={view === 'tabs' ? () => setNewOpen(true) : undefined}
            onAddUrl={view === 'player' ? () => setAddUrlOpen(true) : undefined}
          />
        )}
        {view === 'player' &&
          active?.kind === 'audio' &&
          (active.embed ? (
            <EmbedView
              key={active.id}
              item={active}
              libraryOpen={libraryOpen}
              onToggleLibrary={() => setLibraryOpen((v) => !v)}
            />
          ) : (
            <AudioView
              item={active}
              libraryOpen={libraryOpen}
              onToggleLibrary={() => setLibraryOpen((v) => !v)}
              viewActive={viewActive}
              onSendToStudio={onSendToStudio}
            />
          ))}
        {view === 'tabs' && active?.kind === 'score' && (
          <Suspense fallback={<div className={styles.loading}>Loading tab editor</div>}>
            <TabWorkspace
              key={active.id}
              item={active}
              libraryOpen={libraryOpen}
              onToggleLibrary={() => setLibraryOpen((v) => !v)}
              librarySidebar={tabHandlesLibrary && showLibrary ? sidebarNode : null}
              libraryDocked={tabHandlesLibrary && showLibrary && !libraryAsDrawer}
              viewActive={viewActive}
              initialMode={active.id === editOnOpen ? 'edit' : undefined}
              onSendToStudio={
                onSendToStudio
                  ? () => {
                      useStudioStore.getState().importMidiFromTabs(active.name, [
                        { startBeat: 0, durationBeats: 1, pitch: 60, velocity: 100, channel: 0 },
                        { startBeat: 1, durationBeats: 1, pitch: 64, velocity: 100, channel: 0 },
                        { startBeat: 2, durationBeats: 1, pitch: 67, velocity: 100, channel: 0 },
                        { startBeat: 3, durationBeats: 1, pitch: 72, velocity: 100, channel: 0 },
                      ])
                      onSendToStudio()
                    }
                  : undefined
              }
            />
          </Suspense>
        )}
      </section>
    </div>
  )
}

function LibraryRow({
  item,
  active,
  playing,
  onOpen,
}: {
  item: MediaItem
  active: boolean
  playing: boolean
  onOpen: () => void
}) {
  const [editing, setEditing] = useState(false)
  const [details, setDetails] = useState(false)
  const [name, setName] = useState(item.name)
  const [tagText, setTagText] = useState((item.tags ?? []).join(', '))
  const s = useMediaStore.getState()
  const statusLabel = STATUSES.find((x) => x.id === item.status)?.label
  return (
    <li
      className={`${styles.item} ${active && playing ? styles.itemPlaying : active ? styles.itemActive : ''} ${details ? styles.itemOpen : ''}`}
    >
      <div className={styles.itemRow}>
        <button
          type="button"
          className={`${styles.itemStar} ${item.favorite ? styles.itemStarOn : ''}`}
          aria-pressed={!!item.favorite}
          aria-label={item.favorite ? `Unfavourite ${item.name}` : `Favourite ${item.name}`}
          title={item.favorite ? 'Favourite' : 'Mark as favourite'}
          onClick={() => void s.updateItem(item.id, { favorite: !item.favorite })}
        >
          {item.favorite ? '★' : '☆'}
        </button>
        <button
          type="button"
          className={styles.itemMain}
          onClick={() => {
            onOpen()
          }}
          onDoubleClick={() => setEditing(true)}
          title={item.fileName}
        >
          <span className={styles.itemIcon}>
            {item.kind === 'score' ? (
              <TabGlyph size={16} />
            ) : item.embed?.provider === 'youtube' ? (
              <YouTubeGlyph size={15} />
            ) : item.embed?.provider === 'spotify' ? (
              <SpotifyGlyph size={15} />
            ) : (
              <NoteGlyph size={14} />
            )}
          </span>
          {editing ? (
            <InputField
              className={styles.renameInput}
              value={name}
              autoFocus
              onClick={(e) => e.stopPropagation()}
              onChange={(e) => setName(e.target.value)}
              onBlur={() => {
                setEditing(false)
                if (name.trim() && name !== item.name)
                  void s.updateItem(item.id, { name: name.trim() })
              }}
              onKeyDown={(e) => {
                if (e.key === 'Enter') (e.target as HTMLInputElement).blur()
                if (e.key === 'Escape') {
                  setName(item.name)
                  setEditing(false)
                }
              }}
            />
          ) : (
            <span className={styles.itemText}>
              <span className={styles.itemName}>{item.name}</span>
              <span className={styles.itemMeta}>
                {item.artist ||
                  (item.kind === 'score'
                    ? 'Tab'
                    : item.embed
                      ? item.embed.provider === 'youtube'
                        ? 'YouTube'
                        : 'Spotify'
                      : 'Backing track')}
                {item.duration > 0 && ` · ${formatTime(item.duration).replace(/\.\d$/, '')}`}
                {statusLabel && ` · ${statusLabel}`}
                {(item.tags ?? []).length > 0 &&
                  ` · ${(item.tags ?? []).map((t) => `#${t}`).join(' ')}`}
              </span>
            </span>
          )}
        </button>
        <button
          type="button"
          className={styles.itemDelete}
          aria-label={`Delete ${item.name}`}
          title="Delete"
          onClick={() => {
            if (confirm(`Delete "${item.name}" from the library?`)) void s.removeItem(item.id)
          }}
        >
          ×
        </button>
        <button
          type="button"
          className={styles.itemMore}
          aria-label={`Status and tags for ${item.name}`}
          aria-expanded={details}
          title="Status and tags"
          onClick={() => setDetails((v) => !v)}
        >
          ⋯
        </button>
      </div>
      {details && (
        <div className={styles.itemDetails}>
          <Select
            value={item.status ?? ''}
            onChange={(e) =>
              void s.updateItem(item.id, {
                status: (e.target.value || null) as LearnStatus | null,
              })
            }
            aria-label={`Status of ${item.name}`}
          >
            <option value="">No status</option>
            {STATUSES.map((st) => (
              <option key={st.id} value={st.id}>
                {st.label}
              </option>
            ))}
          </Select>
          <InputField
            value={tagText}
            placeholder="Tags: rock, easy, set 1"
            onChange={(e) => setTagText(e.target.value)}
            onBlur={() => {
              const next = parseTags(tagText)
              setTagText(next.join(', '))
              if (next.join(',') !== (item.tags ?? []).join(','))
                void s.updateItem(item.id, { tags: next })
            }}
            onKeyDown={(e) => {
              if (e.key === 'Enter') (e.target as HTMLInputElement).blur()
            }}
            aria-label={`Tags for ${item.name}`}
          />
          {item.info && (item.info.tempo || item.info.key) && (
            <span className={styles.dim}>
              {[item.info.key, item.info.tempo ? `${item.info.tempo} bpm` : '']
                .filter(Boolean)
                .join(' · ')}
            </span>
          )}
          {!item.embed && (
            <HardwareButton
              size="small"
              label="Share as practice pack"
              title="One file with the song, its paired recording, loops, markers and notes"
              onClick={() => {
                void tonePresetNames(item.tone)
                  .then((names) => s.exportPack(item.id, names))
                  .then((blob) => {
                    const url = URL.createObjectURL(blob)
                    const link = document.createElement('a')
                    link.href = url
                    link.download = `${item.name}${PACK_EXTENSION}`
                    link.click()
                    setTimeout(() => URL.revokeObjectURL(url), 10_000)
                  })
                  .catch((err: unknown) =>
                    useMediaStore.setState({
                      error: `Could not make the practice pack: ${err instanceof Error ? err.message : String(err)}`,
                    }),
                  )
              }}
            />
          )}
        </div>
      )}
    </li>
  )
}

function EmptyState({
  view,
  onImport,
  onNewSong,
  onAddUrl,
}: {
  view: 'tabs' | 'player'
  onImport: () => void | undefined
  onNewSong?: (() => void) | undefined
  onAddUrl?: (() => void) | undefined
}) {
  if (view === 'player') {
    return (
      <div className={styles.empty}>
        <h3>Practice with backing tracks</h3>

        <p className="label">
          Import audio (mp3, wav, flac, ogg, m4a) for full speed, transpose, and A-B loops, or add a
          YouTube / Spotify URL to practice right from the player.
        </p>

        <p className="label">Local audio plays through your rig's output.</p>

        <div style={{ display: 'flex', gap: '8px', justifyContent: 'center', flexWrap: 'wrap' }}>
          <HardwareButton variant="accent" label="Import files" onClick={onImport} />
          {onAddUrl && <HardwareButton label="Add YouTube / Spotify URL" onClick={onAddUrl} />}
        </div>
      </div>
    )
  }

  return (
    <div className={styles.empty}>
      <h3>Practice with interactive tabs</h3>

      <p className="label">
        Import Guitar Pro (.gp, .gp3–.gp5, .gpx), MusicXML, AlphaTex or MIDI (.mid/.midi), or start
        a new tab song from scratch.
      </p>

      <p className="label">Everything plays through your rig's output.</p>

      <div style={{ display: 'flex', gap: '8px', justifyContent: 'center', flexWrap: 'wrap' }}>
        <HardwareButton variant="accent" label="Import files" onClick={onImport} />
        {onNewSong && <HardwareButton label="New tab song" onClick={onNewSong} />}
      </div>
    </div>
  )
}

function AudioView({
  item,
  libraryOpen,
  onToggleLibrary,
  viewActive,
  onSendToStudio,
}: {
  item: MediaItem
  libraryOpen: boolean
  onToggleLibrary: () => void
  viewActive: boolean
  onSendToStudio?: (() => void) | undefined
}) {
  const position = useMediaStore((st) => st.position)
  const duration = useMediaStore((st) => st.duration)
  const practice = useMediaStore((st) => st.practice)
  const loadState = useMediaStore((st) => st.loadState)
  const progress = useMediaStore((st) => st.loadProgress)
  const detail = useMediaStore((st) => st.detail)
  const playing = useMediaStore((st) => st.playing)
  const [practiceOpen, setPracticeOpen] = useState(false)
  const isPhone = useIsMobile()
  const topbarRef = useRef<HTMLDivElement | null>(null)
  const footerRef = useRef<HTMLDivElement | null>(null)
  const topbarRoving = useRovingToolbar(topbarRef, 'horizontal')
  const footerRoving = useRovingToolbar(footerRef, 'horizontal')
  const s = useMediaStore.getState()
  const total = duration || item.duration
  const loopOn = practice.loopEnabled && practice.loopStart !== null
  const countInBars = practice.countInBars
  const live = useMediaStore((st) => st.items.find((i) => i.id === item.id)) ?? item
  const items = useMediaStore((st) => st.items)
  const scoreMarkers = useMemo(
    () => syncedScoreSections(items, item.id, total),
    [items, item.id, total],
  )
  const toneSections: ToneSection[] = [
    { key: START_KEY, label: 'Start', at: 0 },
    ...item.markers.map((m) => ({ key: m.id, label: `Marker ${m.label}`, at: m.time })),
  ]
  useToneFollower(live.tone, toneSections, position + 0.15 * practice.speed, playing)

  const addMarker = () => {
    const label = String.fromCharCode(65 + (item.markers.length % 26))
    const markers = [...item.markers, { id: newMediaId(), label, time: position }].sort(
      (a, b) => a.time - b.time,
    )
    void s.updateItem(item.id, { markers })
  }

  return (
    <div className={`${tabStyles.ws} ${styles.audioWs}`}>
      <header
        ref={topbarRef}
        className={tabStyles.topbar}
        role="toolbar"
        aria-label="Backing track header"
        {...topbarRoving}
      >
        <div className={tabStyles.topLeft}>
          <HardwareButton
            size="small"
            focusableWhenDisabled
            label="Library"
            ariaLabel={libraryOpen ? 'Hide library' : 'Show library'}
            hideLabelBelow="md"
            icon={<I.LibraryIcon size={15} />}
            active={libraryOpen}
            onClick={onToggleLibrary}
          />
          <div className={tabStyles.songTitle} title={item.fileName}>
            <strong>{item.name}</strong>
            {item.artist && <span>{item.artist}</span>}
          </div>
          {loadState === 'loading' && (
            <span className={tabStyles.footerNote}>Loading {Math.round(progress * 100)}%</span>
          )}
        </div>
        <div className={tabStyles.topRight}>
          <span data-tour="media-practice" style={{ display: 'inline-flex' }}>
            <WorkspacePopover
              label="Practice controls"
              triggerText="Practice"
              hideLabelBelow="sm"
              icon={<I.TempoIcon size={15} />}
              placement="bottom-end"
              sheetOnMobile
              width="wide"
              open={practiceOpen}
              onOpenChange={setPracticeOpen}
              title="Speed presets, trainer, A-B loop, transpose & volume"
            >
              <PracticeControls />
            </WorkspacePopover>
          </span>
          <span data-tour="media-tonelink" style={{ display: 'inline-flex' }}>
            <WorkspacePopover
              label="Tone"
              triggerText={live.tone?.scene != null ? `Tone · S${live.tone.scene + 1}` : 'Tone'}
              icon={<I.ToneIcon size={15} />}
              active={live.tone?.scene != null}
              tone="on"
              width="tone"
              sheetOnMobile
              title="Rig tone for this song: a scene, and a slot per marker"
            >
              <ToneLink
                tone={live.tone ?? null}
                sections={toneSections}
                onChange={(tone) => void useMediaStore.getState().updateItem(item.id, { tone })}
              />
            </WorkspacePopover>
          </span>
          <div className={styles.markers}>
            <HardwareButton
              size="small"
              focusableWhenDisabled
              label="+ Marker"
              ariaLabel="Add section marker at playhead"
              hideLabelBelow="sm"
              icon={<I.SectionIcon size={15} />}
              onClick={addMarker}
            />
            {item.markers.map((m, i) => {
              const next = item.markers[i + 1]?.time ?? total
              return (
                <span key={m.id} className={styles.markerChip}>
                  <button
                    type="button"
                    onClick={() => void s.seek(m.time)}
                    title={`Go to ${m.label} (${formatTime(m.time)})`}
                  >
                    {m.label}
                  </button>
                  <button
                    type="button"
                    onClick={() => s.setLoop(m.time, next, true)}
                    title={`Loop section ${m.label}`}
                    aria-label={`Loop section ${m.label}`}
                  >
                    <I.LoopIcon size={12} />
                  </button>
                  <button
                    type="button"
                    onClick={() =>
                      void s.updateItem(item.id, {
                        markers: item.markers.filter((x) => x.id !== m.id),
                      })
                    }
                    aria-label={`Remove marker ${m.label}`}
                    title="Remove marker"
                  >
                    ×
                  </button>
                </span>
              )
            })}
            {scoreMarkers.map((m, i) => {
              const next = scoreMarkers[i + 1]?.time ?? total
              return (
                <span key={m.id} className={`${styles.markerChip} ${styles.scoreMarkerChip}`}>
                  <button
                    type="button"
                    onClick={() => void s.seek(m.time)}
                    title={`${m.label} (${m.sourceName}, bar ${m.bar + 1} · ${formatTime(m.time)})`}
                  >
                    {m.label}
                  </button>
                  <button
                    type="button"
                    onClick={() => s.setLoop(m.time, next, true)}
                    title={`Loop score section ${m.label}`}
                    aria-label={`Loop score section ${m.label}`}
                  >
                    <I.LoopIcon size={12} />
                  </button>
                </span>
              )
            })}
          </div>
        </div>
      </header>

      <div className={styles.playerVisualStack}>
        <PlayerVisualStage item={live} viewActive={viewActive} />
        <div className={styles.waveDock}>
          <Waveform
            peaks={item.peaks}
            duration={total}
            position={position}
            loopStart={practice.loopStart}
            loopEnd={practice.loopEnd}
            loopEnabled={practice.loopEnabled}
            markers={item.markers}
            scoreMarkers={scoreMarkers.map((m) => ({
              id: m.id,
              label: m.label,
              time: m.time,
              title: `${m.label} (${m.sourceName}, bar ${m.bar + 1})`,
            }))}
            onSeek={(t) => void s.seek(t)}
            onLoopChange={(a, b) => s.setLoop(a, b, true)}
            height={isPhone ? 46 : 56}
            zoomable
            detail={detail}
            playing={playing}
          />
        </div>
      </div>

      <footer
        ref={footerRef}
        className={tabStyles.footer}
        role="toolbar"
        aria-label="Backing track transport"
        data-tour="media-transport"
        {...footerRoving}
      >
        {onSendToStudio && (
          <HardwareButton
            size="small"
            label="Send to STUDIO"
            title="Import this track into STUDIO"
            onClick={() => {
              const bpm = useTempoStore.getState().bpm
              const durSec = duration || item.duration || 16
              const beats = Math.max(4, (durSec * bpm) / 60)
              useStudioStore.getState().importAudioFromPlayer(item.name, beats, `media:${item.id}`)
              onSendToStudio()
            }}
          />
        )}
        <TransportButtons />
        {isPhone ? (
          <HardwareButton
            size="small"
            focusableWhenDisabled
            iconOnly
            label={loopOn ? 'Loop on (L)' : 'Loop off (L)'}
            icon={<I.LoopIcon size={15} />}
            active={loopOn}
            tone="on"
            onClick={() => s.toggleLoop()}
          />
        ) : (
          <ButtonGroup label="A-B loop" focusableWhenDisabled>
            <HardwareButton
              size="small"
              focusableWhenDisabled
              label="Loop"
              ariaLabel={loopOn ? 'Loop on (L)' : 'Loop off (L)'}
              icon={<I.LoopIcon size={15} />}
              active={loopOn}
              tone="on"
              onClick={() => s.toggleLoop()}
            />
            <HardwareButton
              size="small"
              focusableWhenDisabled
              label="A"
              ariaLabel="Set loop start here ([)"
              onClick={() => s.setLoopPoint('start', position)}
            />
            <HardwareButton
              size="small"
              focusableWhenDisabled
              label="B"
              ariaLabel="Set loop end here (])"
              onClick={() => s.setLoopPoint('end', position)}
            />
          </ButtonGroup>
        )}
        {!isPhone && (
          <>
            <Stepper
              label="Speed (pitch preserved)"
              value={`${Math.round(practice.speed * 100)}%`}
              decrementIcon={<I.MinusIcon size={14} />}
              incrementIcon={<I.PlusIcon size={14} />}
              decrementLabel="Slower (−5%)"
              incrementLabel="Faster (+5%)"
              resetLabel={`Speed ${Math.round(practice.speed * 100)}%, reset to 100%`}
              resetTitle="Speed — click to reset to 100%"
              focusableWhenDisabled
              onDecrement={() => s.setSpeed(practice.speed - 0.05)}
              onIncrement={() => s.setSpeed(practice.speed + 0.05)}
              onReset={() => s.setSpeed(1)}
            />
            <Stepper
              label="Transpose"
              value={`${practice.semitones > 0 ? '+' : ''}${practice.semitones} st`}
              decrementIcon={<I.FlatIcon size={14} />}
              incrementIcon={<I.SharpIcon size={14} />}
              decrementLabel="Down a semitone"
              incrementLabel="Up a semitone"
              resetLabel={`Transpose ${practice.semitones} semitones, reset`}
              resetTitle="Transpose — click to reset"
              focusableWhenDisabled
              onDecrement={() => s.setSemitones(practice.semitones - 1)}
              onIncrement={() => s.setSemitones(practice.semitones + 1)}
              onReset={() => s.setSemitones(0)}
            />
            <HardwareButton
              size="small"
              focusableWhenDisabled
              label="Count"
              ariaLabel={
                countInBars
                  ? `Count-in: ${countInBars} bar${countInBars > 1 ? 's' : ''} (click to change)`
                  : 'Count-in off (click for 1 bar)'
              }
              badge={countInBars || undefined}
              icon={<I.CountInIcon size={15} />}
              active={countInBars > 0}
              tone="on"
              onClick={() =>
                useMediaStore
                  .getState()
                  .setCountIn({ countInBars: countInBars >= 2 ? 0 : countInBars + 1 })
              }
            />
            <ButtonGroup label="Track volume" title="Track volume">
              <I.VolumeIcon size={15} />
              <input
                className={styles.volume}
                type="range"
                min={0}
                max={200}
                value={Math.round(practice.volume * 100)}
                onChange={(e) => s.setVolume(Number(e.target.value) / 100)}
                onDoubleClick={() => s.setVolume(1)}
                aria-label="Track volume"
              />
            </ButtonGroup>
          </>
        )}
      </footer>
    </div>
  )
}
