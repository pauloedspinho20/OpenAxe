import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { Tone3000LibraryEntry } from '../../../tone3000/library'
import { Tone3000Library, useTone3000Library } from '../../../tone3000/library'
import { apiFindSimilarModels } from '../../../tone3000/client'
import {
  ensureToneModel,
  importToneModel,
  listToneModels,
  toneAssetId,
  toneSnapshot,
} from '../../../tone3000/importTone'
import { formatSimilarityPercent } from '../../../tone3000/audioPrep'
import { simpleToneNames } from '../../../tone3000/simpleNames'
import { useSettingsStore } from '../../../state/settingsStore'
import { bulkDownloadToneModels } from '../../../tone3000/bulkDownload'
import { useTone3000Browser } from '../../../tone3000/browserStore'
import type {
  Gear,
  SimilarModelMatch,
  Tone,
  Tone3000Model,
  Tone3000Slot,
} from '../../../tone3000/types'
import {
  ChevronLeftIcon,
  Dialog,
  HardwareButton,
  HardwareSwitch,
  HelpIcon,
  OutlineButton,
  Spinner,
} from '@openaxe/ui'
import { startTour } from '../../../onboarding/tourRunner'
import { EffectParamsPanel } from '../../global/EffectParamsPanel/EffectParamsPanel'
import type { PresetBlock } from '../../../presets/types'
import type { GraphRig } from '../../../engine/GraphRig'
import { BlockMonitorControls } from '../BlockMonitorControls/BlockMonitorControls'
import { LiveBlockPresetBar } from '../BlockPresetBar/BlockPresetBar'
import { ChannelSelector } from '../ChannelSelector/ChannelSelector'
import { RelatedThumb } from './RelatedThumb'
import styles from './NamModelDetails.module.css'

export interface NamModelDetailsProps {
  open: boolean
  onClose: () => void
  kindLabel: string
  loadedName: string | null
  entry: Tone3000LibraryEntry | null
  slot?: Tone3000Slot
  blockId?: string | null
  /** The live block; when given, its parameter controls appear at the top of the dialog. */
  block?: PresetBlock | null
  /** Optional rig used to wire live IN/OUT meters for the block. */
  rig?: GraphRig | null
  loadTarget?: {
    loadModel: (json: string, info: { id: string; name: string }) => Promise<unknown>
    loadIR: (buffer: AudioBuffer, info: { id: string; name: string }) => void
  } | null
  audioContext?: AudioContext | null
  /**
   * Called after a variant loads into the block, instead of `onClose`. A host
   * that opened this dialog from a larger surface (the Tone3000 catalog) uses
   * it to dismiss that surface too, so a load lands back on the rig rather
   * than on the catalog behind the dialog.
   */
  onLoaded?: (() => void) | undefined
  /**
   * Called when the user clicks a Tone2Vec Related Tone card, for a host that shows
   * the tone itself. Without it, the tone opens in this same dialog.
   */
  onSelectTone?: ((tone: Tone) => void) | undefined
  /** Choosing a file hands it over here, downloaded, instead of loading it into a block. */
  onUse?: ((entry: Tone3000LibraryEntry) => void) | undefined
  zIndex?: number | undefined
}

const GEAR_LABELS: Record<string, string> = {
  amp: 'Amp Model',
  'amp-cab': 'Amp+Cab Model',
  pedal: 'Pedal Model',
  outboard: 'Outboard Model',
  space: 'Space Model',
  cab: 'Cab IR',
  experimental: 'Experimental',
}

function formatDate(iso: string | null): string | null {
  if (!iso) return null
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return null
  return date.toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' })
}

export function NamModelDetails({
  open,
  onClose,
  kindLabel,
  loadedName,
  entry: ownEntry,
  slot,
  blockId,
  block,
  rig,
  loadTarget,
  audioContext,
  onLoaded,
  onSelectTone,
  onUse,
  zIndex = 320,
}: NamModelDetailsProps) {
  /** A related tone opened over the dialog's own one. Its files still load into the same block. */
  const [relatedTone, setRelatedTone] = useState<Tone | null>(null)
  const resolvedSlot: Tone3000Slot = slot ?? ownEntry?.kind ?? 'model'
  const entry = useMemo<Tone3000LibraryEntry | null>(() => {
    if (!relatedTone) return ownEntry
    return {
      id: `tone3000:${resolvedSlot}:${relatedTone.id}`,
      kind: resolvedSlot,
      name: relatedTone.title,
      creator: relatedTone.user.username,
      sourceUrl: relatedTone.url,
      toneTitle: relatedTone.title,
      imageUrl: relatedTone.images?.[0] ?? null,
      importedAt: 0,
      tone: toneSnapshot(relatedTone),
      model: null,
    }
  }, [relatedTone, ownEntry, resolvedSlot])

  const tone = entry?.tone ?? null
  const model = entry?.model ?? null
  const heroImage = tone?.images?.[0] ?? entry?.imageUrl ?? null
  const title = tone?.title ?? entry?.toneTitle ?? entry?.name ?? loadedName ?? kindLabel
  const uploadedOn = formatDate(tone?.created_at ?? null)

  const openBrowser = useTone3000Browser((s) => s.openBrowser)
  const catalogOpen = useTone3000Browser((s) => s.open)
  const libraryEntries = useTone3000Library((s) => s.entries)
  const [liveModels, setLiveModels] = useState<Tone3000Model[] | null>(null)
  const [modelsLoading, setModelsLoading] = useState(false)
  const [modelsError, setModelsError] = useState<string | null>(null)
  const [downloadingId, setDownloadingId] = useState<string | null>(null)
  const [bulkDownloading, setBulkDownloading] = useState(false)
  const [bulkSummary, setBulkSummary] = useState<string | null>(null)
  const [relatedMatches, setRelatedMatches] = useState<SimilarModelMatch[]>([])

  const toneId = tone?.id ?? null

  // Reopening, or moving to another block, starts from the dialog's own tone.
  useLayoutEffect(() => {
    if (open) setRelatedTone(null)
  }, [open, blockId])

  // Related Tones sit at the bottom: show the tone they open from its top.
  const titleRef = useRef<HTMLDivElement>(null)
  const shownToneId = useRef(toneId)
  useEffect(() => {
    if (shownToneId.current === toneId) return
    shownToneId.current = toneId
    titleRef.current?.parentElement?.firstElementChild?.scrollIntoView?.({ block: 'start' })
  }, [toneId])

  const selectRelatedTone = (next: Tone) => {
    if (onSelectTone) onSelectTone(next)
    else setRelatedTone(next.id === ownEntry?.tone?.id ? null : next)
  }

  useEffect(() => {
    // The previous tone's files must not be offered under this one while its own load.
    setLiveModels(null)
    setModelsError(null)
    setBulkSummary(null)
    if (!open || !toneId) return
    let cancelled = false
    setModelsLoading(true)
    void (async () => {
      try {
        const models = await listToneModels(toneId)
        if (cancelled) return
        setLiveModels(models)
      } catch (err: unknown) {
        if (cancelled) return
        setModelsError(err instanceof Error ? err.message : String(err))
      } finally {
        if (!cancelled) setModelsLoading(false)
      }
    })()
    return () => {
      cancelled = true
    }
  }, [open, toneId])

  const displayModels: Tone3000Model[] | null = useMemo(() => {
    if (liveModels) return liveModels
    // Offline / not connected: every file of this tone already in the library.
    const cached = tone
      ? libraryEntries.filter((e) => e.tone?.id === tone.id && e.model && e.kind === resolvedSlot)
      : []
    if (tone && cached.length > 0) {
      return cached.map((e) => ({
        id: e.model!.id,
        name: e.model!.name,
        size: e.model!.size,
        architecture_version: e.model!.architecture_version,
        model_url: '',
        created_at: '',
        updated_at: '',
        user_id: tone.user.id,
        tone_id: tone.id,
      }))
    }
    if (tone && model) {
      return [
        {
          id: model.id,
          name: model.name,
          size: model.size,
          architecture_version: model.architecture_version,
          model_url: '',
          created_at: '',
          updated_at: '',
          user_id: tone.user.id,
          tone_id: tone.id,
        },
      ]
    }
    return null
  }, [liveModels, tone, model, libraryEntries, resolvedSlot])

  const referenceA2ModelId = useMemo(() => {
    if (resolvedSlot !== 'model') return null
    if (model && model.architecture_version === '2') return model.id
    const firstA2 = liveModels?.find((m) => m.architecture_version === '2')
    return firstA2?.id ?? null
  }, [resolvedSlot, model, liveModels])

  useEffect(() => {
    if (!open || !tone || !referenceA2ModelId) {
      setRelatedMatches([])
      return
    }
    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
      setRelatedMatches([])
      return
    }
    const controller = new AbortController()
    let cancelled = false
    void (async () => {
      try {
        const res = await apiFindSimilarModels(
          { model_id: referenceA2ModelId, limit: 8, gear: [tone.gear] },
          controller.signal,
        )
        if (cancelled) return
        const seen = new Map<number, SimilarModelMatch>()
        for (const match of res.data) {
          if (match.tone.id === tone.id) continue
          const prev = seen.get(match.tone.id)
          if (!prev || match.similarity > prev.similarity) {
            seen.set(match.tone.id, match)
          }
        }
        setRelatedMatches(
          [...seen.values()].sort((a, b) => b.similarity - a.similarity).slice(0, 6),
        )
      } catch {
        // Degrade silently on 404 (pending/unsupported model), offline, or unauthenticated.
        if (!cancelled) setRelatedMatches([])
      }
    })()
    return () => {
      cancelled = true
      controller.abort()
    }
  }, [open, tone, referenceA2ModelId])

  const isCached = (modelId: number) => {
    const id = toneAssetId(resolvedSlot, modelId)
    return libraryEntries.some((e) => e.id === id)
  }

  const handleDownloadOne = async (m: Tone3000Model) => {
    if (!tone) return
    setDownloadingId(String(m.id))
    try {
      await importToneModel(tone, m, resolvedSlot)
    } catch (err) {
      setModelsError(err instanceof Error ? err.message : String(err))
    } finally {
      setDownloadingId(null)
    }
  }

  const handleUse = async (m: Tone3000Model) => {
    if (!tone || !onUse) return
    setDownloadingId(String(m.id))
    setModelsError(null)
    try {
      onUse(await ensureToneModel(tone, m, resolvedSlot))
    } catch (err) {
      setModelsError(err instanceof Error ? err.message : String(err))
    } finally {
      setDownloadingId(null)
    }
  }

  const handleDownloadMissing = async () => {
    if (!tone || !displayModels) return
    const missing = displayModels.filter((m) => !isCached(m.id) && m.model_url)
    if (missing.length === 0) return
    setBulkDownloading(true)
    setBulkSummary(null)
    try {
      const result = await bulkDownloadToneModels({
        tone,
        models: missing,
        slot: resolvedSlot,
        onProgress: (p) => {
          setDownloadingId(p.status === 'downloading' ? String(p.modelId) : null)
          setBulkSummary(`Downloading ${p.modelName}, ${p.current} of ${p.total}`)
        },
      })
      setBulkSummary(`${result.ok} downloaded, ${result.skipped} skipped, ${result.failed} failed`)
      if (result.failed > 0 && result.errors.length > 0) setModelsError(result.errors.join('; '))
    } catch (err) {
      setModelsError(err instanceof Error ? err.message : String(err))
    } finally {
      setBulkDownloading(false)
      setDownloadingId(null)
    }
  }

  const handleLoad = async (m: Tone3000Model) => {
    if (!blockId || !loadTarget) return
    const id = toneAssetId(resolvedSlot, m.id)
    setModelsError(null)
    try {
      const blob = await Tone3000Library.getBlob(id)
      if (!blob) {
        throw new Error('The downloaded file is missing from the library - download it again.')
      }
      if (resolvedSlot === 'model') {
        await loadTarget.loadModel(await blob.text(), { id, name: m.name })
      } else {
        if (!audioContext) throw new Error('Audio is not running - cannot decode the IR.')
        const buf = await audioContext.decodeAudioData(await blob.arrayBuffer())
        loadTarget.loadIR(buf, { id, name: m.name })
      }
      await Tone3000Library.notifyLoaded()
      if (onLoaded) onLoaded()
      else onClose()
    } catch (err) {
      setModelsError(
        `Could not load "${m.name}": ${err instanceof Error ? err.message : String(err)}`,
      )
    }
  }

  const missingCount = displayModels ? displayModels.filter((m) => !isCached(m.id)).length : 0
  const VARIANT_LIMIT = 12
  const [showAllVariants, setShowAllVariants] = useState(false)

  useEffect(() => {
    setShowAllVariants(false)
  }, [toneId])

  const visibleModels = useMemo(() => {
    if (!displayModels) return null
    return showAllVariants ? displayModels : displayModels.slice(0, VARIANT_LIMIT)
  }, [displayModels, showAllVariants])

  const simpleNames = useSettingsStore((s) => s.simpleToneNames)
  const setSimpleNames = useSettingsStore((s) => s.setSimpleToneNames)
  /** What each file is listed as, by id. All of them count, also the ones not shown yet. */
  const shownNames = useMemo(() => {
    const models = displayModels ?? []
    const names = models.map((m) => m.name)
    const shown = simpleNames ? simpleToneNames(names) : names
    return new Map(models.map((m, i) => [m.id, shown[i]!]))
  }, [displayModels, simpleNames])

  const showVariantsSection = Boolean(
    modelsLoading || modelsError || (displayModels && displayModels.length > 0),
  )
  const hasControls = open && block && blockId && !relatedTone

  return (
    <Dialog
      open={open}
      onClose={onClose}
      title="Model Details"
      // Set here, not inherited: opened from the catalog, this dialog renders inside the
      // catalog's and would pick up its wider --dialog-w.
      width="100%"
      mobilePresentation="sheet"
      data-tour="nam-model-details"
      zIndex={zIndex}
      headerActions={
        <div style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
          {/* Only for a block in the rig, and not when this dialog sits on the catalog already. */}
          {block && blockId && !catalogOpen && (
            <HardwareButton
              size="small"
              label="Models"
              title="Browse the Tone3000 catalog"
              onClick={() => {
                // The catalog layers below this dialog, so it has to close first.
                onClose()
                openBrowser({ blockId, slot: resolvedSlot, gear: block.kind as Gear })
              }}
            />
          )}
          <HardwareButton
            size="small"
            icon={<HelpIcon size={14} />}
            iconOnly
            label="Tour this dialog"
            title="Tour Block Details & Presets"
            onClick={() => void startTour('block-details')}
          />
        </div>
      }
    >
      <div
        className={`${styles.columns} ${hasControls || relatedTone || showVariantsSection ? styles.two : ''}`}
      >
        <div className={styles.column}>
          {relatedTone && (
            <div>
              <HardwareButton
                size="small"
                icon={<ChevronLeftIcon size={14} />}
                label="Back"
                title="Back to this block's tone"
                onClick={() => setRelatedTone(null)}
              />
            </div>
          )}
          {hasControls && (
            <>
              <ChannelSelector
                blockId={blockId}
                rig={rig ?? null}
                context={audioContext ?? null}
                variant="list"
              />
              <div data-tour="block-preset-bar">
                <LiveBlockPresetBar kind={block.kind} blockId={blockId} block={block} />
              </div>
              <div className={styles.controlsRow}>
                <div className={styles.controls}>
                  <EffectParamsPanel inDetails key={blockId} blockId={blockId} block={block} />
                </div>
                <div className={styles.group} data-tour="block-monitor">
                  <BlockMonitorControls
                    active={open}
                    blockId={blockId}
                    block={block}
                    rig={rig}
                    label={kindLabel}
                  />
                </div>
              </div>
            </>
          )}
          {showVariantsSection && (
            <div className={`${styles.section} ${styles.variants}`}>
              <div className={styles.sectionHeader}>
                <span className={`label ${styles.sectionLabel}`}>
                  {displayModels ? `Tone Variants (${displayModels.length})` : 'Tone Variants'}
                </span>
                {missingCount > 0 && (
                  <HardwareButton
                    size="small"
                    label={`Download all (${missingCount})`}
                    loading={bulkDownloading}
                    disabled={downloadingId !== null}
                    onClick={() => void handleDownloadMissing()}
                  />
                )}
              </div>
              {displayModels && displayModels.length > 1 && (
                <div className={styles.namesSwitch}>
                  <HardwareSwitch
                    label="Simple names"
                    labelPosition="left"
                    size="small"
                    description="Leave out the words that all the names share"
                    checked={simpleNames}
                    onChange={setSimpleNames}
                  />
                </div>
              )}
              {bulkSummary && (
                <p className={`label ${styles.bulkSummary}`} role="status">
                  {bulkSummary}
                </p>
              )}
              {modelsLoading && !displayModels?.length && <Spinner label="Loading the file list" />}

              {modelsError && <p className={styles.error}>{modelsError}</p>}
              {visibleModels && visibleModels.length > 0 && (
                <ul className={styles.variantList}>
                  {visibleModels.map((m) => {
                    const cached = isCached(m.id)
                    return (
                      <li key={m.id} className={styles.variantRow}>
                        <span className={styles.modelInfo}>
                          <span className={styles.modelName} title={m.name}>
                            {shownNames.get(m.id)}
                          </span>
                          <span className={`label ${styles.modelMeta}`}>
                            {m.size} · A{m.architecture_version}
                          </span>
                        </span>
                        <span className={styles.variantActions}>
                          {onUse ? (
                            <HardwareButton
                              size="small"
                              label="Use"
                              ariaLabel={`Use ${m.name}`}
                              loading={downloadingId === String(m.id)}
                              disabled={downloadingId !== null || (!cached && !m.model_url)}
                              onClick={() => void handleUse(m)}
                            />
                          ) : !cached ? (
                            <HardwareButton
                              size="small"
                              label="Download"
                              ariaLabel={`Download ${m.name}`}
                              loading={downloadingId === String(m.id)}
                              disabled={bulkDownloading || !m.model_url}
                              onClick={() => void handleDownloadOne(m)}
                            />
                          ) : (
                            <HardwareButton
                              size="small"
                              variant={entry?.model?.id === m.id ? 'accent' : 'default'}
                              label={entry?.model?.id === m.id ? 'Loaded' : 'Load'}
                              disabled={!blockId || !loadTarget}
                              onClick={() => void handleLoad(m)}
                            ></HardwareButton>
                          )}
                        </span>
                      </li>
                    )
                  })}
                </ul>
              )}
              {displayModels && displayModels.length > VARIANT_LIMIT && (
                <OutlineButton
                  onClick={() => setShowAllVariants((v) => !v)}
                  aria-expanded={showAllVariants}
                >
                  {showAllVariants ? 'Show less' : `Show all (${displayModels.length})`}
                </OutlineButton>
              )}
            </div>
          )}
        </div>
        <div className={styles.column} ref={titleRef}>
          {heroImage && <img src={heroImage} alt="" className={styles.heroImage} loading="lazy" />}
          <div>
            <div className={styles.toneTitle}>{title}</div>
            <div className={styles.badgeRow}>
              <span className={styles.badge}>
                {tone ? (GEAR_LABELS[tone.gear] ?? kindLabel) : kindLabel}
              </span>
              {tone?.format && <span className={styles.badge}>{tone.format.toUpperCase()}</span>}
              {model && (
                <span className={styles.badge}>
                  {model.size} · A{model.architecture_version}
                </span>
              )}
            </div>
          </div>

          {entry && (
            <div className={styles.creatorRow}>
              {tone?.user?.avatar_url && (
                <img src={tone.user.avatar_url} alt="" className={styles.avatar} />
              )}
              <span className={styles.creatorName}>Captured by {entry.creator}</span>
              {uploadedOn && <span className={`label ${styles.uploadDate}`}>· {uploadedOn}</span>}
            </div>
          )}

          {tone && (
            <div className={styles.metrics}>
              <div className={styles.metric}>
                <span className={styles.metricValue}>{tone.downloads_count ?? 0}</span>
                <span className={`label ${styles.metricLabel}`}>Downloads</span>
              </div>
              <div className={styles.metric}>
                <span className={styles.metricValue}>{tone.favorites_count ?? 0}</span>
                <span className={`label ${styles.metricLabel}`}>Likes</span>
              </div>
              <div className={styles.metric}>
                <span className={styles.metricValue}>{tone.models_count ?? 0}</span>
                <span className={`label ${styles.metricLabel}`}>Models</span>
              </div>
            </div>
          )}

          {tone?.description && <p className={styles.description}>{tone.description}</p>}

          {!displayModels && model && (
            <div className={styles.section}>
              <span className={`label ${styles.sectionLabel}`}>This Block's Model</span>
              <div className={styles.modelRow}>
                <span className={styles.modelName}>{model.name}</span>
                <span className={`label ${styles.modelMeta}`}>
                  {model.size} · Architecture {model.architecture_version}
                </span>
              </div>
            </div>
          )}

          {tone && (tone.sizes?.length ?? 0) > 0 && (
            <div className={styles.section}>
              <span className={`label ${styles.sectionLabel}`}>Available Sizes</span>
              <div className={styles.chips}>
                {tone.sizes.map((size) => (
                  <span key={size} className={styles.chip}>
                    {size}
                  </span>
                ))}
              </div>
            </div>
          )}

          {tone && (tone.makes?.length ?? 0) > 0 && (
            <div className={styles.section}>
              <span className={`label ${styles.sectionLabel}`}>Gear</span>
              <div className={styles.chips}>
                {tone.makes.map((make) => (
                  <span key={make} className={styles.chip}>
                    {make}
                  </span>
                ))}
              </div>
            </div>
          )}

          {tone && (tone.tags?.length ?? 0) > 0 && (
            <div className={styles.section}>
              <span className={`label ${styles.sectionLabel}`}>Tags</span>
              <div className={styles.chips}>
                {tone.tags.map((tag) => (
                  <span key={tag} className={styles.chip}>
                    {tag}
                  </span>
                ))}
              </div>
            </div>
          )}

          {tone?.license && (
            <div className={styles.section}>
              <span className={`label ${styles.sectionLabel}`}>License</span>
              <p className={styles.licenseText}>{tone.license}</p>
            </div>
          )}

          {!entry && (
            <p className={styles.note}>
              Loaded from a local file - no Tone3000 data is available for it.
            </p>
          )}
          {entry && !tone && (
            <p className={styles.note}>
              Full details weren't cached for this import - re-import the model from the Tone3000
              catalog to see everything.
            </p>
          )}

          {relatedMatches.length > 0 && (
            <div className={styles.section}>
              <span className={`label ${styles.sectionLabel}`}>Related Tones · Tone2Vec</span>
              <ul className={styles.relatedGrid}>
                {relatedMatches.map((match) => (
                  <li key={match.tone.id}>
                    <button
                      type="button"
                      className={styles.relatedCard}
                      onClick={() => selectRelatedTone(match.tone)}
                    >
                      <RelatedThumb
                        gear={match.tone.gear}
                        imageUrl={match.tone.images?.[0] ?? null}
                      />
                      <span className={styles.relatedInfo}>
                        <span className={styles.relatedTitle}>{match.tone.title}</span>
                        <span className={styles.relatedMeta}>
                          {formatSimilarityPercent(match.similarity)} match ·{' '}
                          {match.tone.user.username}
                        </span>
                      </span>
                    </button>
                  </li>
                ))}
              </ul>
            </div>
          )}

          {entry?.sourceUrl && /^https:\/\//i.test(entry.sourceUrl) && (
            <div className={styles.footer}>
              <a href={entry.sourceUrl} target="_blank" rel="noreferrer" className={styles.link}>
                View on Tone3000 →
              </a>
            </div>
          )}
        </div>
      </div>
    </Dialog>
  )
}
