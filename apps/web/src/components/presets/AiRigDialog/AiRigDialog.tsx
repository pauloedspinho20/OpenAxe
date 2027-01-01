import { useEffect, useMemo, useState } from 'react'
import {
  BlockIcon,
  BottomSheet,
  ButtonGroup,
  Callout,
  Dialog,
  HardwareButton,
  InputField,
  Select,
  TextAreaField,
  toast,
} from '@openaxe/ui'
import { AI_MODEL_OPTIONS, BUILTIN_AI_OPTION, type AiModelTier } from '../../../ai/backend'
import { useAiRigStore } from '../../../ai/aiStore'
import type { RigBlueprint } from '../../../ai/blueprint'
import { createAiPresetId, isMissing } from '../../../ai/blueprintToPreset'
import { bestDownload, rankCaptures } from '../../../ai/captureCandidates'
import { downloadOf, searchKey, useCaptureStore } from '../../../ai/captureStore'
import { useCaptureActivity } from '../../../capture/captureActivity'
import type { GraphRig } from '../../../engine/GraphRig'
import { useIsMobile } from '../../../hooks/useViewport'
import { gainDb } from '../../../effects/paramSchema'
import { applyPreset } from '../../../presets/apply'
import { trackRigLoad } from '../../../state/rigLoadStore'
import { savePreset } from '../../../presets/presetStore'
import { useCurrentPresetStore } from '../../../state/currentPresetStore'
import { useGraphStore } from '../../../state/graphStore'
import { usePresetBankStore } from '../../../state/presetBankStore'
import { useSettingsStore } from '../../../state/settingsStore'
import { useTone3000Auth } from '../../../tone3000/authStore'
import { useTone3000Browser } from '../../../tone3000/browserStore'
import { useTone3000Library } from '../../../tone3000/library'
import { MAX_REQUEST_CHARS } from '../../../ai/catalogPrompt'
import { usePresetSaving } from '../usePresetSaving'
import { GetCapturesDialog } from './GetCapturesDialog'
import { RigBlockPanel } from './RigBlockPanel'
import { rigBlocks, rigBlockState } from './rigBlocks'
import { rigLoadingState } from './rigLoadingState'
import { RigPreview } from './RigPreview'
import styles from './AiRigDialog.module.css'

export interface AiRigDialogProps {
  rig: GraphRig | null
  context: AudioContext | null
}

const EXAMPLES = [
  {
    label: 'Metal, 2 scenes',
    prompt: 'Peavey 5150 with a tubescreamer for scene 1, and a delay and reverb for scene 2',
  },
  {
    label: 'Clean',
    prompt:
      'Fender clean with compressor and spring reverb for scene 1, slapback delay for scene 2',
  },
  {
    label: 'Rock, 3 scenes',
    prompt:
      'Marshall JCM800 crunch for scene 1, chorus clean for scene 2, solo boost with delay and hall reverb for scene 3',
  },
  {
    label: 'Bass in 3 paths',
    prompt:
      'Bass rig with a gate split into 3 paths: clean with EQ and compressor, a Darkglass preamp into an Ampeg amp, and a Metal Zone',
  },
  {
    label: 'Shoegaze',
    prompt: 'Ambient shoegaze with chorus, granular delay, and huge reverb',
  },
] as const

export function AiRigDialog({ rig, context }: AiRigDialogProps) {
  const open = useAiRigStore((s) => s.open)
  const closeDialog = useAiRigStore((s) => s.closeDialog)
  const capabilities = useAiRigStore((s) => s.capabilities)
  const tier = useAiRigStore((s) => s.tier)
  const setTier = useAiRigStore((s) => s.setTier)
  const cachedByTier = useAiRigStore((s) => s.cachedByTier)
  const status = useAiRigStore((s) => s.status)
  const activity = useAiRigStore((s) => s.activity)
  const downloadedModel = useAiRigStore((s) => s.downloadedModel)
  const error = useAiRigStore((s) => s.error)
  const prompt = useAiRigStore((s) => s.prompt)
  const setPrompt = useAiRigStore((s) => s.setPrompt)
  const blueprint = useAiRigStore((s) => s.blueprint)
  const compiled = useAiRigStore((s) => s.compiled)
  const warnings = useAiRigStore((s) => s.warnings)
  const generate = useAiRigStore((s) => s.generate)
  const cancel = useAiRigStore((s) => s.cancel)
  const deleteCachedModel = useAiRigStore((s) => s.deleteCachedModel)

  const [previewSceneIdx, setPreviewSceneIdx] = useState(0)
  const [refineText, setRefineText] = useState('')
  const [applying, setApplying] = useState<'apply' | 'save' | null>(null)
  const [confirmingCaptures, setConfirmingCaptures] = useState(false)
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [sheetOpen, setSheetOpen] = useState(false)
  const [modelOpen, setModelOpen] = useState(false)
  // The rig that Start over left. It stays until a new one replaces it.
  const [leftRig, setLeftRig] = useState<RigBlueprint | null>(null)
  const isMobile = useIsMobile()
  const captureTraining = useCaptureActivity((s) => s.training)

  const { guardUnsaved, dialogs: unsavedDialogs } = usePresetSaving(rig, {
    place: (slot) => {
      usePresetBankStore.getState().setActive(slot)
      return `Placed in preset slot ${slot + 1}`
    },
    zIndex: 350,
  })

  // Captures may have been added or cleared since the rig was made.
  const libraryEntries = useTone3000Library((s) => s.entries)
  const refreshLibrary = useAiRigStore((s) => s.refreshLibrary)
  useEffect(() => {
    if (open) void refreshLibrary()
  }, [open, libraryEntries, refreshLibrary])

  // A new rig opens on its first scene, with a block that still needs a capture selected.
  const presetId = compiled?.preset.id
  useEffect(() => {
    const rig = useAiRigStore.getState().compiled
    const blocks = rig ? rigBlocks(rig, 0) : []
    setPreviewSceneIdx(0)
    setSheetOpen(false)
    setSelectedId((blocks.find((b) => b.needsCapture) ?? blocks[0])?.block.id ?? null)
  }, [presetId])

  // Missing captures are searched for as soon as there is a rig, once the user has agreed to it.
  const connected = useTone3000Auth((s) => s.status === 'connected')
  const autoSearch = useSettingsStore((s) => s.aiToneSearch)
  const setAutoSearch = useSettingsStore((s) => s.setAiToneSearch)
  const searchMissing = useCaptureStore((s) => s.searchMissing)
  const retrySignedOut = useCaptureStore((s) => s.retrySignedOut)
  useEffect(() => {
    if (presetId && autoSearch) void searchMissing()
  }, [presetId, autoSearch, searchMissing])
  useEffect(() => {
    if (connected) void retrySignedOut()
  }, [connected, retrySignedOut])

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

  // First use needs the download size and the license; after that, one line is enough.
  const showModelChoice = modelOpen || cachedByTier[tier] === false
  const reviewing = compiled !== null && blueprint !== null && blueprint !== leftRig

  const scenes = compiled?.preset.scenes?.slice(0, blueprint?.scenes.length) ?? []
  const scene = Math.min(previewSceneIdx, Math.max(0, scenes.length - 1))
  const blocks = useMemo(() => (compiled ? rigBlocks(compiled, scene) : []), [compiled, scene])
  const selected = blocks.find((b) => b.block.id === selectedId)
  const library = useAiRigStore((s) => s.library)
  const account = useCaptureStore((s) => s.account)
  const readingAccount = useCaptureStore((s) => s.readingAccount)
  const searches = useCaptureStore((s) => s.searches)
  const downloads = useCaptureStore((s) => s.downloads)
  const getting = useCaptureStore((s) => s.getting)
  const missing = useMemo(() => compiled?.resolutions.filter(isMissing) ?? [], [compiled])
  const capturesNeeded = missing.length
  const wanted = useMemo(
    () =>
      missing.flatMap((capture) => {
        const { kind, match } = capture
        const found = searches[searchKey(kind, match.query)]
        const tones = found?.status === 'done' ? found.tones : undefined
        const candidate = bestDownload(rankCaptures(kind, match.query, { library, account, tones }))
        return candidate ? [{ capture, candidate }] : []
      }),
    [missing, searches, library, account],
  )
  const searching = missing.some(
    ({ kind, match }) =>
      (readingAccount && match.source === 'unmatched') ||
      searches[searchKey(kind, match.query)]?.status === 'searching',
  )
  const downloading = useMemo(
    () =>
      new Set(
        compiled?.resolutions.flatMap((r) => {
          const download = downloadOf(downloads, r)
          return download && !download.problem ? [r.blockId] : []
        }),
      ),
    [compiled, downloads],
  )
  const captureStatus = getting
    ? `Downloading ${getting.done + 1} of ${getting.total}`
    : capturesNeeded > 0 &&
      `${capturesNeeded} ${capturesNeeded === 1 ? 'capture' : 'captures'} needed${searching ? (readingAccount ? ' · Looking in your TONE3000 account' : ' · Searching TONE3000') : ''}`
  const searchable = missing.find((r) => r.match.source === 'unmatched' && r.match.query)

  const handleGenerate = () => {
    if (!prompt.trim() || busy || blockedByCapture) return
    void generate(prompt)
  }

  const handleRefine = () => {
    if (!refineText.trim() || busy || blockedByCapture) return
    // Kept if it fails or is cancelled, so it can be sent again.
    void generate(refineText, { refine: true }).then(() => {
      if (useAiRigStore.getState().blueprint !== blueprint) setRefineText('')
    })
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
    setApplying(saveToBank ? 'save' : 'apply')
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
        const result = await trackRigLoad(applyPreset(context, preset, rig, useGraphStore))
        // Unsaved, it belongs to no preset: Save then asks for a name instead of
        // writing over the preset that was loaded before.
        useCurrentPresetStore.getState().setSaved(saveToBank ? preset : null)
        const missing = result.missingAssets.length + capturesNeeded
        const missingNote =
          missing > 0
            ? `${missing} ${missing === 1 ? 'block needs' : 'blocks need'} a capture. Click a block to pick one.`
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
        toast.info('Power on audio first to apply directly to the live rig, or click Save preset.')
        return
      }
      closeDialog()
    } catch (err) {
      toast.error('Failed to apply AI preset', {
        description: err instanceof Error ? err.message : String(err),
      })
    } finally {
      setApplying(null)
    }
  }

  const selectBlock = (blockId: string) => {
    setSelectedId(blockId)
    if (isMobile) setSheetOpen(true)
  }

  // The catalog opens above this dialog and closes on its own.
  const browsing = useTone3000Browser((s) => s.pick !== null)
  const sheetShown = isMobile && !browsing && reviewing && sheetOpen && selected !== undefined
  const panel = selected && compiled && blueprint && (
    <RigBlockPanel rig={selected} blueprint={blueprint} compiled={compiled} scene={scene} />
  )
  const selectedState =
    selected &&
    [selected.path && `Path ${selected.path}`, rigBlockState(selected)].filter(Boolean).join(' · ')

  return (
    <Dialog
      open={open}
      // Escape reaches both: it closes the block's sheet first.
      onClose={() => (sheetShown ? setSheetOpen(false) : closeDialog())}
      closeDisabled={browsing || confirmingCaptures}
      title="AI RIG BUILDER"
      width={reviewing ? 'min(1240px, 94vw)' : 'min(720px, 94vw)'}
      maxHeight="min(90svh, 860px)"
      zIndex={320}
      mobilePresentation="fullscreen"
      loading={activity && rigLoadingState(activity, { downloadedModel, onCancel: cancel })}
    >
      {!supported ? (
        <Callout variant="warning" title="WebGPU is not available in this browser">
          <p>
            {capabilities?.reason ??
              'The AI rig builder is free and runs on your own GPU. Try Chrome, Edge or Safari with WebGPU turned on.'}
          </p>
        </Callout>
      ) : (
        <>
          {blockedByCapture && (
            <div role="alert">
              <Callout variant="warning" title="CAPTURE training is using WebGPU">
                <p>Wait for the training to finish. Both at once can run out of GPU memory.</p>
              </Callout>
            </div>
          )}
          {error && (
            <div role="alert">
              <Callout variant="warning" title="The rig could not be built">
                <p>{error}</p>
              </Callout>
            </div>
          )}

          {!reviewing ? (
            <>
              <TextAreaField
                label="Describe your guitar or bass rig"
                placeholder="Name the gear, the effects and what each scene is for"
                value={prompt}
                maxLength={MAX_REQUEST_CHARS}
                onChange={(e) => setPrompt(e.target.value)}
                onKeyDown={(e) => {
                  if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
                    e.preventDefault()
                    handleGenerate()
                  }
                }}
              />
              <div className={styles.row} role="group" aria-label="Examples">
                <span className={styles.meta}>Try</span>
                {EXAMPLES.map((example) => (
                  <HardwareButton
                    key={example.label}
                    size="small"
                    label={example.label}
                    title={example.prompt}
                    onClick={() => setPrompt(example.prompt)}
                  />
                ))}
              </div>

              <div className={styles.model} role="group" aria-label="AI model">
                {showModelChoice ? (
                  <>
                    <Select
                      label="AI model"
                      value={tier}
                      onChange={(e) => setTier(e.target.value as AiModelTier)}
                    >
                      {modelOptions.map((opt) => (
                        <option key={opt.tier} value={opt.tier}>
                          {opt.label} ({opt.sizeLabel})
                        </option>
                      ))}
                    </Select>
                    <span className={styles.meta}>
                      {selectedOption.license} · {selectedOption.vramHint} ·{' '}
                      {cachedByTier[tier] ? 'On this device' : 'Downloads once, on first use'}
                    </span>
                    {tier !== 'builtin' && cachedByTier[tier] && (
                      <HardwareButton
                        size="small"
                        label="Delete download"
                        title="Delete the AI model from this device"
                        onClick={() => void deleteCachedModel(tier)}
                      />
                    )}
                    {modelOpen && (
                      <HardwareButton
                        size="small"
                        label="Done"
                        onClick={() => setModelOpen(false)}
                      />
                    )}
                  </>
                ) : (
                  <>
                    <span className={styles.meta}>
                      {selectedOption.label}. Free, private, and runs on your GPU.
                    </span>
                    <HardwareButton
                      size="small"
                      label="Change"
                      ariaLabel="Change the AI model"
                      onClick={() => setModelOpen(true)}
                    />
                  </>
                )}
              </div>

              <div className={styles.footer}>
                {compiled && (
                  <HardwareButton label="Back to the rig" onClick={() => setLeftRig(null)} />
                )}
                <HardwareButton
                  className={styles.primary}
                  variant="accent"
                  label="Generate rig"
                  disabled={!prompt.trim() || blockedByCapture}
                  onClick={handleGenerate}
                />
              </div>
            </>
          ) : (
            <div className={styles.review}>
              <div className={styles.scroll}>
                <div className={styles.row}>
                  <h3 className={styles.rigName}>{compiled.preset.name}</h3>
                  <ButtonGroup
                    mode="radiogroup"
                    label="Scene"
                    value={String(scene)}
                    onChange={(value) => setPreviewSceneIdx(Number(value))}
                    items={scenes.map((s, i) => ({
                      value: String(i),
                      label: `${i + 1} ${s.name || 'Scene'}`,
                      badge: Math.abs(s.level - 1) > 0.02 ? gainDb(s.level) : undefined,
                    }))}
                  />
                  <span className={styles.needed} role="status">
                    {captureStatus}
                  </span>
                  {(wanted.length > 0 || getting) && (
                    <HardwareButton
                      size="small"
                      variant="accent"
                      label="Get captures"
                      loading={getting !== null || searching}
                      title="Download the best match for each block that needs a capture"
                      onClick={() => setConfirmingCaptures(true)}
                    />
                  )}
                </div>
                {blueprint.notes && <p className={styles.text}>{blueprint.notes}</p>}
                {warnings.length > 0 && (
                  <ul className={styles.warnings} aria-label="Changes made to fit the rig">
                    {[...new Set(warnings)].map((warning) => (
                      <li key={warning}>{warning}</li>
                    ))}
                  </ul>
                )}
                {autoSearch === null && searchable && (
                  <Callout title="Search TONE3000 for the missing captures?">
                    <p>
                      Each time a rig needs captures, the builder can look for them by itself, first
                      in your own TONE3000 lists and then in the catalog. Only the names of the gear
                      are sent, such as “{searchable.match.query}”. Your description stays on this
                      device. You can change this in Settings.
                    </p>
                    <div className={styles.answers}>
                      <HardwareButton
                        size="small"
                        variant="accent"
                        label="Search automatically"
                        onClick={() => setAutoSearch(true)}
                      />
                      <HardwareButton
                        size="small"
                        label="No, I’ll search"
                        onClick={() => setAutoSearch(false)}
                      />
                    </div>
                  </Callout>
                )}
                <div className={styles.stage}>
                  <RigPreview
                    compiled={compiled}
                    scene={scene}
                    downloading={downloading}
                    selectedId={isMobile && !sheetOpen ? null : selectedId}
                    onSelect={selectBlock}
                  />
                  {!isMobile && selected && (
                    <section className={styles.side} aria-label={`${selected.label} settings`}>
                      <header className={styles.sideHeader}>
                        <BlockIcon kind={selected.block.kind} size={24} />
                        <h4 className={styles.sideTitle}>{selected.label}</h4>
                        <span className={styles.meta}>{selectedState}</span>
                      </header>
                      {panel}
                    </section>
                  )}
                </div>
              </div>

              <div className={styles.footer}>
                <form
                  className={styles.refine}
                  onSubmit={(e) => {
                    e.preventDefault()
                    handleRefine()
                  }}
                >
                  <InputField
                    aria-label="Change something"
                    placeholder="Change something: make the metal path quieter"
                    value={refineText}
                    maxLength={MAX_REQUEST_CHARS}
                    onChange={(e) => setRefineText(e.target.value)}
                  />
                  <HardwareButton
                    type="submit"
                    label="Refine"
                    disabled={blockedByCapture || !refineText.trim()}
                  />
                </form>
                <HardwareButton label="Start over" onClick={() => setLeftRig(blueprint)} />
                <HardwareButton
                  className={styles.primary}
                  label="Apply to rig"
                  loading={applying === 'apply'}
                  disabled={applying !== null || !rig}
                  title={rig ? 'Load this rig now, without saving it' : 'Power on audio to apply'}
                  onClick={() => requestApplyToRig(false)}
                />
                <HardwareButton
                  variant="accent"
                  label="Save preset"
                  loading={applying === 'save'}
                  disabled={applying !== null}
                  title="Save this rig as a new preset and load it"
                  onClick={() => requestApplyToRig(true)}
                />
              </div>
            </div>
          )}
        </>
      )}
      {isMobile && (
        <BottomSheet
          open={sheetShown}
          onClose={() => setSheetOpen(false)}
          title={selected?.label ?? ''}
          subtitle={selectedState}
          titleIcon={selected && <BlockIcon kind={selected.block.kind} size={20} />}
          zIndex={340}
        >
          <div className={styles.sheet}>{panel}</div>
        </BottomSheet>
      )}
      <GetCapturesDialog
        open={confirmingCaptures}
        wanted={wanted}
        without={capturesNeeded - wanted.length}
        onClose={() => setConfirmingCaptures(false)}
        onConfirm={() => {
          setConfirmingCaptures(false)
          void useCaptureStore.getState().getCaptures(wanted)
        }}
      />
      {unsavedDialogs}
    </Dialog>
  )
}
