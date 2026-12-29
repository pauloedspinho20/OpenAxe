import { useEffect, useMemo, useState } from 'react'
import { Dialog, HardwareButton, Select, toast } from '@openaxe/ui'
import { AI_MODEL_OPTIONS, BUILTIN_AI_OPTION, type AiModelTier } from '../../../ai/backend'
import { importTone3000Hit, searchTone3000ForQuery } from '../../../ai/assetResolver'
import { useAiRigStore } from '../../../ai/aiStore'
import { createAiPresetId } from '../../../ai/blueprintToPreset'
import { useCaptureActivity } from '../../../capture/captureActivity'
import type { GraphRig } from '../../../engine/GraphRig'
import { applyPreset } from '../../../presets/apply'
import { savePreset } from '../../../presets/presetStore'
import { useCurrentPresetStore } from '../../../state/currentPresetStore'
import { useGraphStore } from '../../../state/graphStore'
import { usePresetBankStore } from '../../../state/presetBankStore'
import { Tone3000Library, type Tone3000LibraryEntry } from '../../../tone3000/library'
import type { Tone } from '../../../tone3000/types'
import { usePresetSaving } from '../usePresetSaving'
import styles from './AiRigDialog.module.css'

export interface AiRigDialogProps {
  rig: GraphRig | null
  context: AudioContext | null
}

const EXAMPLE_PROMPTS = [
  'Peavey 5150 with a tubescreamer for scene 1, and a delay and reverb for scene 2',
  'Fender clean with compressor and spring reverb for scene 1, slapback delay for scene 2',
  'Marshall JCM800 crunch for scene 1, chorus clean for scene 2, solo boost with delay and hall reverb for scene 3',
  'Ambient shoegaze with chorus, granular delay, and huge reverb',
] as const

export function AiRigDialog({ rig, context }: AiRigDialogProps) {
  const open = useAiRigStore((s) => s.open)
  const closeDialog = useAiRigStore((s) => s.closeDialog)
  const capabilities = useAiRigStore((s) => s.capabilities)
  const tier = useAiRigStore((s) => s.tier)
  const setTier = useAiRigStore((s) => s.setTier)
  const cachedByTier = useAiRigStore((s) => s.cachedByTier)
  const status = useAiRigStore((s) => s.status)
  const progress = useAiRigStore((s) => s.progress)
  const error = useAiRigStore((s) => s.error)
  const prompt = useAiRigStore((s) => s.prompt)
  const setPrompt = useAiRigStore((s) => s.setPrompt)
  const blueprint = useAiRigStore((s) => s.blueprint)
  const compiled = useAiRigStore((s) => s.compiled)
  const warnings = useAiRigStore((s) => s.warnings)
  const generate = useAiRigStore((s) => s.generate)
  const cancel = useAiRigStore((s) => s.cancel)
  const setAssetOverride = useAiRigStore((s) => s.setAssetOverride)
  const deleteCachedModel = useAiRigStore((s) => s.deleteCachedModel)

  const [previewSceneIdx, setPreviewSceneIdx] = useState(0)
  const [refineText, setRefineText] = useState('')
  const [applying, setApplying] = useState(false)
  const [library, setLibrary] = useState<Tone3000LibraryEntry[]>([])
  const [t3kResults, setT3kResults] = useState<Record<string, Tone[]>>({})
  const [t3kSearching, setT3kSearching] = useState<string | null>(null)
  const [t3kImporting, setT3kImporting] = useState<string | null>(null)
  const captureTraining = useCaptureActivity((s) => s.training)

  const { guardUnsaved, dialogs: unsavedDialogs } = usePresetSaving(rig, {
    place: (slot) => {
      usePresetBankStore.getState().setActive(slot)
      return `Placed in preset slot ${slot + 1}`
    },
    zIndex: 350,
  })

  useEffect(() => {
    if (!open) return
    let cancelled = false
    void Tone3000Library.list().then((items) => {
      if (!cancelled) setLibrary(items)
    })
    return () => {
      cancelled = true
    }
  }, [open])

  useEffect(() => {
    setPreviewSceneIdx(0)
    setT3kResults({})
  }, [compiled?.preset.id])

  const modelOptions = useMemo(() => {
    const opts = [...AI_MODEL_OPTIONS]
    if (capabilities?.builtinAi) {
      opts.unshift(BUILTIN_AI_OPTION)
    }
    return opts
  }, [capabilities?.builtinAi])

  const selectedOption =
    modelOptions.find((m) => m.tier === tier) ?? modelOptions[0] ?? AI_MODEL_OPTIONS[0]!

  const busy = status === 'loading-model' || status === 'generating'
  const blockedByCapture = captureTraining && tier !== 'builtin'
  const supported = capabilities === null || capabilities.webgpu || capabilities.builtinAi

  const previewScenes = useMemo(() => {
    if (!compiled || !blueprint) return []
    const count = Math.max(1, Math.min(8, blueprint.scenes.length))
    return (compiled.preset.scenes ?? []).slice(0, count)
  }, [compiled, blueprint])

  const activePreviewScene = previewScenes[previewSceneIdx] ?? previewScenes[0]

  const handleGenerate = () => {
    if (!prompt.trim() || busy || blockedByCapture) return
    void generate(prompt)
  }

  const handleRefine = () => {
    if (!refineText.trim() || busy || blockedByCapture) return
    const text = refineText
    setRefineText('')
    void generate(text, { refine: true })
  }

  const requestApplyToRig = (saveToBank: boolean) => {
    if (!compiled) return
    if (rig && context) {
      guardUnsaved(() => void handleApplyToRig(saveToBank))
    } else {
      void handleApplyToRig(saveToBank)
    }
  }

  const handleApplyToRig = async (saveToBank: boolean) => {
    if (!compiled) return
    setApplying(true)
    try {
      // The dialog keeps its result, so each save needs an id of its own.
      const now = Date.now()
      const preset = saveToBank
        ? { ...compiled.preset, id: createAiPresetId(now), createdAt: now, updatedAt: now }
        : compiled.preset
      if (saveToBank) {
        await savePreset(preset)
        const bank = usePresetBankStore.getState()
        const freeSlot = bank.slots.findIndex((id) => id == null)
        if (freeSlot >= 0) {
          bank.setSlot(freeSlot, preset.id)
          bank.setActive(freeSlot)
        }
      }

      if (rig && context) {
        const result = await applyPreset(context, preset, rig, useGraphStore)
        // Unsaved, it belongs to no preset: Save then asks for a name instead of
        // writing over the preset that was loaded before.
        useCurrentPresetStore.getState().setSaved(saveToBank ? preset : null)
        const missingNote =
          result.missingAssets.length > 0
            ? `${result.missingAssets.length} capture(s) not downloaded yet — click a block to pick one.`
            : undefined
        toast.success(
          saveToBank ? `Saved & loaded "${preset.name}"` : `Applied "${preset.name}" to rig`,
          missingNote ? { description: missingNote } : undefined,
        )
      } else if (saveToBank) {
        toast.success(`Saved "${preset.name}"`, {
          description: 'Power on audio to hear it in the rig.',
        })
      } else {
        toast.info(
          'Power on audio first to apply directly to the live rig, or click Save as New Preset.',
        )
        return
      }
      closeDialog()
    } catch (err) {
      toast.error('Failed to apply AI preset', {
        description: err instanceof Error ? err.message : String(err),
      })
    } finally {
      setApplying(false)
    }
  }

  const handleSearchT3k = async (
    resKey: string,
    kind: Parameters<typeof searchTone3000ForQuery>[0],
    query: string,
  ) => {
    setT3kSearching(resKey)
    try {
      const hits = await searchTone3000ForQuery(kind, query, 3)
      setT3kResults((prev) => ({ ...prev, [resKey]: hits }))
      if (hits.length === 0) {
        toast.info(`No TONE3000 matches found for "${query}"`)
      }
    } catch (err) {
      toast.error('TONE3000 search failed', {
        description: err instanceof Error ? err.message : String(err),
      })
    } finally {
      setT3kSearching(null)
    }
  }

  const handleImportT3kHit = async (
    resKey: string,
    kind: Parameters<typeof importTone3000Hit>[1],
    tone: Tone,
  ) => {
    const importKey = `${resKey}:${tone.id}`
    setT3kImporting(importKey)
    try {
      const entry = await importTone3000Hit(tone, kind)
      setLibrary(await Tone3000Library.list())
      await setAssetOverride(resKey, {
        id: entry.id,
        name: entry.toneTitle ?? entry.name,
      })
      toast.success(`Imported "${tone.title}"`, {
        description: `By ${tone.user.username} (${tone.license})`,
      })
    } catch (err) {
      toast.error('Failed to import capture', {
        description: err instanceof Error ? err.message : String(err),
      })
    } finally {
      setT3kImporting(null)
    }
  }

  const compatibleLocalEntries = (kind: string) =>
    library.filter((entry) => {
      if (kind === 'cab') return entry.kind === 'ir'
      if (entry.kind === 'ir') return false
      const g = entry.tone?.gear
      if (!g) return true
      if (kind === 'amp' || kind === 'amp-cab') return g === 'amp' || g === 'amp-cab'
      return g === kind
    })

  return (
    <Dialog
      open={open}
      onClose={closeDialog}
      title="AI RIG BUILDER (LOCAL WEBGPU)"
      width="min(780px, 94vw)"
      maxHeight="min(86svh, 780px)"
      zIndex={320}
      mobilePresentation="fullscreen"
    >
      <div className={styles.body}>
        {!supported ? (
          <div className={styles.notice}>
            <strong>WebGPU is not available in this browser/webview.</strong>
            <br />
            {capabilities?.reason ??
              'OpenAxe’s free AI Rig Builder runs 100% locally on your GPU via WebGPU. Try Chrome, Edge, or Safari with WebGPU enabled.'}
          </div>
        ) : (
          <>
            <div className={styles.modelBar}>
              <div className={styles.modelSelectGroup}>
                <Select
                  label="Local model"
                  value={tier}
                  disabled={busy}
                  onChange={(e) => setTier(e.target.value as AiModelTier)}
                >
                  {modelOptions.map((opt) => (
                    <option key={opt.tier} value={opt.tier}>
                      {opt.label} ({opt.sizeLabel})
                    </option>
                  ))}
                </Select>
                <span className={styles.modelMeta}>
                  {selectedOption.license} · {selectedOption.vramHint} ·{' '}
                  {cachedByTier[tier] ? 'Cached offline' : 'Downloads once on first run'}
                </span>
              </div>
              {tier !== 'builtin' && cachedByTier[tier] && (
                <HardwareButton
                  size="small"
                  label="Clear Cache"
                  disabled={busy}
                  title="Delete the cached AI model weights from browser storage"
                  onClick={() => void deleteCachedModel(tier)}
                />
              )}
            </div>

            {blockedByCapture && (
              <div className={styles.notice} role="alert">
                <strong>CAPTURE training is using WebGPU.</strong> Wait for training to finish (or
                switch to Browser Built-in AI if available) before running local WebGPU rig
                generation so GPU memory isn’t exhausted.
              </div>
            )}

            <div className={styles.promptSection}>
              <textarea
                className={styles.textarea}
                aria-label="Describe the guitar or bass rig you want to build"
                placeholder='e.g. "Peavey 5150 with a tubescreamer for scene 1, and a delay and reverb for scene 2"'
                value={prompt}
                disabled={busy}
                onChange={(e) => setPrompt(e.target.value)}
                onKeyDown={(e) => {
                  if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
                    e.preventDefault()
                    handleGenerate()
                  }
                }}
              />
              <div className={styles.chips}>
                {EXAMPLE_PROMPTS.map((ex) => (
                  <button
                    key={ex}
                    type="button"
                    className={styles.chip}
                    disabled={busy}
                    onClick={() => setPrompt(ex)}
                  >
                    {ex}
                  </button>
                ))}
              </div>
              <div className={styles.promptActions}>
                <span className={styles.privacyHint}>
                  100% free &amp; private — runs on your GPU via WebGPU, no API key or account.
                </span>
                <div style={{ display: 'flex', gap: 8 }}>
                  {busy ? (
                    <HardwareButton size="small" label="CANCEL" onClick={cancel} />
                  ) : (
                    <HardwareButton
                      size="small"
                      variant="accent"
                      label={compiled ? 'REGENERATE' : 'GENERATE RIG'}
                      disabled={!prompt.trim() || blockedByCapture}
                      onClick={handleGenerate}
                    />
                  )}
                </div>
              </div>
            </div>

            {busy && progress && (
              <div className={styles.progressWrap} role="status" aria-live="polite">
                <div className={styles.progressHeader}>
                  <span>{progress.text}</span>
                  <span>{Math.round(Math.max(0, Math.min(1, progress.progress)) * 100)}%</span>
                </div>
                <div className={styles.progressTrack}>
                  <div
                    className={styles.progressFill}
                    style={{
                      width: `${Math.round(Math.max(0.03, Math.min(1, progress.progress)) * 100)}%`,
                    }}
                  />
                </div>
              </div>
            )}

            {error && <div className={styles.errorBox}>{error}</div>}

            {compiled && blueprint && (
              <div className={styles.preview}>
                <div className={styles.previewHeader}>
                  <h3 className={styles.presetTitle}>{compiled.preset.name}</h3>
                  <span className={styles.modelMeta}>
                    {compiled.preset.blocks.length} blocks · {previewScenes.length} scene
                    {previewScenes.length === 1 ? '' : 's'}
                  </span>
                </div>
                {blueprint.notes && <p className={styles.presetNotes}>{blueprint.notes}</p>}
                {warnings.length > 0 && (
                  <ul className={styles.warnings} aria-label="Changes made to fit the rig">
                    {[...new Set(warnings)].map((warning) => (
                      <li key={warning}>{warning}</li>
                    ))}
                  </ul>
                )}

                <div className={styles.sceneTabs} role="tablist" aria-label="Preview scenes">
                  {previewScenes.map((scene, idx) => {
                    const boostDb =
                      scene.level && Math.abs(scene.level - 1) > 0.02
                        ? ` (${scene.level > 1 ? '+' : ''}${(20 * Math.log10(scene.level)).toFixed(1)} dB)`
                        : ''
                    return (
                      <button
                        key={idx}
                        type="button"
                        role="tab"
                        aria-selected={idx === previewSceneIdx}
                        data-active={idx === previewSceneIdx}
                        className={styles.sceneTab}
                        onClick={() => setPreviewSceneIdx(idx)}
                      >
                        Scene {idx + 1}: {scene.name || `Scene ${idx + 1}`}
                        {boostDb}
                      </button>
                    )
                  })}
                </div>

                <div className={styles.chain} aria-label="Generated signal chain">
                  <span className={styles.railNode}>IN</span>
                  {compiled.preset.blocks.map((block) => {
                    const sceneBlock = activePreviewScene?.blocks[block.id]
                    const bypassed = sceneBlock?.bypass === true
                    const subLabel =
                      block.kind === 'cab'
                        ? (block.irName ?? 'Pick IR')
                        : (block.modelName ?? (block.channels ? 'Pick capture' : undefined))
                    return (
                      <div key={block.id} style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                        <span className={styles.arrow}>→</span>
                        <div className={styles.blockCard} data-bypassed={bypassed}>
                          <span className={styles.blockKind}>
                            {block.kind} {bypassed ? '· OFF' : '· ON'}
                          </span>
                          <span className={styles.blockName}>{block.id}</span>
                          {subLabel && (
                            <span className={styles.blockSub} title={subLabel}>
                              {subLabel}
                            </span>
                          )}
                        </div>
                      </div>
                    )
                  })}
                  <span className={styles.arrow}>→</span>
                  <span className={styles.railNode}>OUT</span>
                </div>

                {compiled.resolutions.length > 0 && (
                  <div className={styles.resolutions}>
                    <p className={styles.resTitle}>Amp, Pedal &amp; Cab Captures</p>
                    {compiled.resolutions.map((res) => {
                      const key = `${res.blockId}:${res.channel}`
                      const locals = compatibleLocalEntries(res.kind)
                      const hits = t3kResults[key]
                      return (
                        <div key={key} className={styles.resRow}>
                          <div className={styles.resInfo}>
                            <strong>
                              {res.blockId} ({res.kind} · Ch {res.channel})
                            </strong>
                            <span>“{res.match.query}”</span>
                            {res.match.source === 'local' ? (
                              <span className={`${styles.badge} ${styles.badgeLocal}`}>
                                Local: {res.match.name}
                              </span>
                            ) : res.match.source === 'factory-pack' ? (
                              <span className={`${styles.badge} ${styles.badgeFactory}`}>
                                Starter Pack: {res.match.name}
                              </span>
                            ) : (
                              <span className={`${styles.badge} ${styles.badgeUnmatched}`}>
                                No local match
                              </span>
                            )}
                          </div>
                          <div className={styles.resControls}>
                            {locals.length > 0 && (
                              <Select
                                aria-label={`Choose local capture for ${res.blockId}`}
                                value={res.match.assetId ?? ''}
                                onChange={(e) => {
                                  const picked = locals.find((l) => l.id === e.target.value)
                                  if (picked) {
                                    void setAssetOverride(key, {
                                      id: picked.id,
                                      name: picked.toneTitle ?? picked.name,
                                    })
                                  }
                                }}
                              >
                                <option value="">Swap local capture</option>
                                {locals.map((entry) => (
                                  <option key={entry.id} value={entry.id}>
                                    {entry.toneTitle ?? entry.name}
                                  </option>
                                ))}
                              </Select>
                            )}
                            <HardwareButton
                              size="small"
                              label={t3kSearching === key ? 'Searching' : 'Search T3K'}
                              disabled={t3kSearching === key}
                              title="Search TONE3000 for this gear capture"
                              onClick={() => void handleSearchT3k(key, res.kind, res.match.query)}
                            />
                            {hits && hits.length > 0 && (
                              <div className={styles.t3kHits}>
                                {hits.map((tone) => {
                                  const importKey = `${key}:${tone.id}`
                                  return (
                                    <div key={tone.id} className={styles.t3kHitCard}>
                                      <a
                                        href={tone.url}
                                        target="_blank"
                                        rel="noreferrer"
                                        className={styles.t3kLink}
                                        title={`By ${tone.user.username} (${tone.license})`}
                                      >
                                        {tone.title}
                                      </a>
                                      <span className={styles.t3kMeta}>
                                        by {tone.user.username} · {tone.license}
                                      </span>
                                      <HardwareButton
                                        size="small"
                                        label={t3kImporting === importKey ? 'Importing' : 'Import'}
                                        disabled={t3kImporting !== null}
                                        onClick={() => void handleImportT3kHit(key, res.kind, tone)}
                                      />
                                    </div>
                                  )
                                })}
                              </div>
                            )}
                          </div>
                        </div>
                      )
                    })}
                  </div>
                )}

                <div className={styles.refineRow}>
                  <input
                    type="text"
                    className={styles.refineInput}
                    placeholder='Refine this rig, e.g. "add a noise gate and make scene 2 +3 dB louder"'
                    value={refineText}
                    disabled={busy}
                    onChange={(e) => setRefineText(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') {
                        e.preventDefault()
                        handleRefine()
                      }
                    }}
                  />
                  <HardwareButton
                    size="small"
                    label="REFINE"
                    disabled={busy || blockedByCapture || !refineText.trim()}
                    onClick={handleRefine}
                  />
                </div>
              </div>
            )}

            <div className={styles.footer}>
              <HardwareButton size="small" label="CLOSE" onClick={closeDialog} />
              {compiled && (
                <>
                  <HardwareButton
                    size="small"
                    label="APPLY TO RIG"
                    disabled={busy || applying || !rig}
                    title={rig ? 'Load this rig into the live engine' : 'Power on audio to apply'}
                    onClick={() => requestApplyToRig(false)}
                  />
                  <HardwareButton
                    size="small"
                    variant="accent"
                    label="SAVE AS NEW PRESET"
                    disabled={busy || applying}
                    onClick={() => requestApplyToRig(true)}
                  />
                </>
              )}
            </div>
          </>
        )}
      </div>
      {unsavedDialogs}
    </Dialog>
  )
}
