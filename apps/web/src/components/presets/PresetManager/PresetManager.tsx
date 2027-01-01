import { useEffect, useMemo, useRef, useState } from 'react'
import { usePresetManager } from '../../../state/presetManager'
import { useAiRigStore } from '../../../ai/aiStore'
import { useGraphStore } from '../../../state/graphStore'
import { useCurrentPresetStore } from '../../../state/currentPresetStore'
import { usePresetBankStore } from '../../../state/presetBankStore'
import { capturePreset } from '../../../presets/capture'
import { applyPreset } from '../../../presets/apply'
import { trackRigLoad } from '../../../state/rigLoadStore'
import { deletePreset, getPreset, listPresets, savePreset } from '../../../presets/presetStore'
import { downloadPresetAsFile, readPresetFromFile } from '../../../presets/presetIO'
import { PRESET_SLOT_COUNT } from '../../../presets/presetBank'
import type { Preset } from '../../../presets/types'
import type { GraphRig } from '../../../engine/GraphRig'
import { useIsMobile } from '../../../hooks/useViewport'
import {
  BottomSheet,
  Dialog,
  HardwareButton,
  HelpIcon,
  InputField,
  OutlineButton,
  toast,
} from '@openaxe/ui'
import { SceneNavigator } from '../../../scenes/sceneNavigator'
import { usePresetSaving } from '../usePresetSaving'
import { startTour } from '../../../onboarding/tourRunner'
import styles from './PresetManager.module.css'
import { StarIcon, StarOutlineIcon } from '../../../../../../packages/ui/src/icons/GeneraIcons'

export interface PresetManagerProps {
  rig: GraphRig | null
  context: AudioContext | null
}

/** Keeps the loaded preset's saved copy in step, so its next Save does not undo a change made here. */
function refreshCurrent(preset: Preset): void {
  const { saved, setSaved } = useCurrentPresetStore.getState()
  if (saved?.id === preset.id) setSaved(preset)
}

type ConfirmState =
  | { kind: 'delete'; slot: number | null; presetId: string; name: string }
  | { kind: 'overwrite'; slot: number; name: string }

/**
 * The preset bank surface: a fixed 512-slot grid (see presets/presetBank.ts)
 * where every saved preset lives in a numbered slot, plus the save-as-new /
 * import / export / delete actions around it.
 * Presets that aren't placed in the bank yet (e.g. imported files) are listed
 * under "Unplaced" and can be placed from there.
 */
export function PresetManager({ rig, context }: PresetManagerProps) {
  const isMobile = useIsMobile()
  const open = usePresetManager((s) => s.open)
  const closeManager = usePresetManager((s) => s.closeManager)
  const bankSlots = usePresetBankStore((s) => s.slots)
  const loadedId = useCurrentPresetStore((s) => s.saved?.id)
  const setBankSlot = usePresetBankStore((s) => s.setSlot)
  const [presets, setPresets] = useState<Preset[]>([])
  /** Asking for the name of the preset SAVE CURRENT is about to make. */
  const [namingNew, setNamingNew] = useState(false)
  const [newName, setNewName] = useState('')
  const [renamingSlot, setRenamingSlot] = useState<number | null>(null)
  const [renameValue, setRenameValue] = useState('')
  const [taggingSlot, setTaggingSlot] = useState<number | null>(null)
  const [tagsValue, setTagsValue] = useState('')
  /** The preset waiting for its new place in the list. */
  const [movingSlot, setMovingSlot] = useState<number | null>(null)
  const [savingSlot, setSavingSlot] = useState<number | null>(null)
  const [saveName, setSaveName] = useState('')
  const [confirm, setConfirm] = useState<ConfirmState | null>(null)
  const [lastConfirm, setLastConfirm] = useState<ConfirmState | null>(null)
  if (confirm !== null && confirm !== lastConfirm) {
    setLastConfirm(confirm)
  }
  const displayConfirm = confirm ?? lastConfirm
  /** What is running: an action, or the id of the preset being loaded. */
  const [task, setTask] = useState<string | null>(null)
  const busy = task !== null
  const [importing, setImporting] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [missingAssetsNote, setMissingAssetsNote] = useState<string | null>(null)

  const exportPreset = (preset: Preset) => {
    downloadPresetAsFile(preset)
    const loop = preset.blocks.find((b) => b.loop)?.loop
    setMissingAssetsNote(
      loop
        ? `“${preset.name}” was exported without the audio of its loop, “${loop.name}”. To share the loop too, export it from the Looper's details.`
        : null,
    )
  }
  const [filterQuery, setFilterQuery] = useState('')
  const [filledOnly, setFilledOnly] = useState(false)
  const [actionSheetTarget, setActionSheetTarget] = useState<{
    slot: number | null
    preset: Preset
  } | null>(null)
  const [lastActionSheet, setLastActionSheet] = useState<{
    slot: number | null
    preset: Preset
  } | null>(null)
  if (actionSheetTarget !== null && actionSheetTarget !== lastActionSheet) {
    setLastActionSheet(actionSheetTarget)
  }
  const displayActionSheet = actionSheetTarget ?? lastActionSheet
  const fileInputRef = useRef<HTMLInputElement>(null)

  const refresh = async () => {
    setPresets(await listPresets())
  }

  useEffect(() => {
    if (open) {
      void refresh()
    } else {
      setFilterQuery('')
      setFilledOnly(false)
      setActionSheetTarget(null)
      setTaggingSlot(null)
      setMovingSlot(null)
      setNamingNew(false)
    }
  }, [open])

  const presetsById = useMemo(() => new Map(presets.map((p) => [p.id, p])), [presets])
  const unplaced = useMemo(
    () => presets.filter((p) => !bankSlots.includes(p.id)),
    [presets, bankSlots],
  )
  const normalizedQuery = filterQuery.trim().toLowerCase()
  const visibleBankSlots = useMemo(() => {
    const all = Array.from({ length: PRESET_SLOT_COUNT }, (_, i) => i)
    if (!filledOnly && !normalizedQuery) return all
    return all.filter((slot) => {
      const presetId = bankSlots[slot]
      const preset = presetId ? (presetsById.get(presetId) ?? null) : null
      if (filledOnly && !preset) return false
      if (!normalizedQuery) return true
      const slotNum = String(slot + 1).padStart(3, '0')
      if (slotNum.includes(normalizedQuery)) return true
      if (!preset) return false
      return (
        preset.name.toLowerCase().includes(normalizedQuery) ||
        preset.tags.some((t) => t.toLowerCase().includes(normalizedQuery))
      )
    })
  }, [filledOnly, normalizedQuery, bankSlots, presetsById])
  const visibleUnplaced = useMemo(() => {
    if (!normalizedQuery) return unplaced
    return unplaced.filter(
      (preset) =>
        preset.name.toLowerCase().includes(normalizedQuery) ||
        preset.tags.some((t) => t.toLowerCase().includes(normalizedQuery)),
    )
  }, [normalizedQuery, unplaced])

  const { guardUnsaved, dialogs: savingDialogs } = usePresetSaving(rig, {
    zIndex: 400,
    place: (slot) => `Placed in preset slot ${slot + 1}`,
    onSaved: refresh,
  })

  if (!open) return null

  const captureCurrent = (
    id: string,
    name: string,
    opts: { tags?: string[]; favorite?: boolean; createdAt?: number } = {},
  ) => capturePreset(id, name, rig!, useGraphStore, opts)

  const handleSave = async () => {
    setNamingNew(false)
    if (!rig) return
    setTask('save')
    setError(null)
    try {
      const id = crypto.randomUUID()
      const firstEmpty = bankSlots.findIndex((s) => s == null)
      const name = newName.trim() || (firstEmpty >= 0 ? `Preset ${firstEmpty + 1}` : 'New preset')
      const preset = captureCurrent(id, name, { tags: [] })
      await savePreset(preset)
      if (firstEmpty >= 0) setBankSlot(firstEmpty, id)
      await refresh()
      toast.success(`Saved "${name}"`, {
        description:
          firstEmpty >= 0
            ? `Placed in preset slot ${firstEmpty + 1}`
            : 'No free bank slot - kept unplaced',
      })
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setTask(null)
    }
  }

  /** Save action for a bank slot: empty slots prompt for a name inline; occupied slots ask before overwriting. */
  const startSave = (slot: number) => {
    if (!rig) {
      setError('Power on to save the current grid as a preset.')
      return
    }
    const presetId = bankSlots[slot]
    if (presetId != null) {
      setConfirm({
        kind: 'overwrite',
        slot,
        name: presetsById.get(presetId)?.name ?? presetId,
      })
      return
    }
    setSavingSlot(slot)
    setSaveName('')
  }

  /** Capture the current rig into a brand-new preset placed in `slot`. */
  const commitSave = async (slot: number) => {
    const name = saveName.trim() || `Preset ${slot + 1}`
    setSavingSlot(null)
    if (!rig) return
    setTask(`slot-${slot}`)
    setError(null)
    try {
      const id = crypto.randomUUID()
      const preset = captureCurrent(id, name, { tags: [] })
      await savePreset(preset)
      setBankSlot(slot, id)
      await refresh()
      toast.success(`Saved "${name}"`, { description: `Placed in preset slot ${slot + 1}` })
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setTask(null)
    }
  }

  /** Replace the preset currently occupying `slot` with the live rig (after confirmation). */
  const overwriteSlot = async (slot: number) => {
    if (!rig) return
    const existingId = bankSlots[slot]
    const existing = existingId ? await getPreset(existingId) : null
    if (!existing) return
    const updated = captureCurrent(existing.id, existing.name, {
      tags: existing.tags,
      favorite: existing.favorite,
      createdAt: existing.createdAt,
    })
    await savePreset(updated)
    refreshCurrent(updated)
    toast.info(`Updated preset in slot ${slot + 1}`, {
      description: `"${existing.name}" now holds the current rig`,
    })
  }

  /** Ask for confirmation before deleting a placed or unplaced preset. */
  const requestDelete = (slot: number | null, presetId: string, name: string) => {
    setConfirm({ kind: 'delete', slot, presetId, name })
  }

  /** Runs the confirmed delete/overwrite action. */
  const handleConfirm = async () => {
    if (!confirm) return
    setTask('confirm')
    setError(null)
    try {
      if (confirm.kind === 'delete') {
        await deletePreset(confirm.presetId)
        if (confirm.slot != null) setBankSlot(confirm.slot, null)
        toast.success(`Deleted "${confirm.name}"`)
      } else if (confirm.kind === 'overwrite') {
        await overwriteSlot(confirm.slot)
      }
      await refresh()
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setTask(null)
      setConfirm(null)
    }
  }

  /**
   * Load `preset` into the live rig - first asking, like the preset bar does,
   * when that would throw away unsaved edits (unless the user turned the
   * warning off in Settings → General).
   */
  const handleLoad = (preset: Preset) => {
    if (!rig || !context) {
      setError('Power on before loading a preset.')
      return
    }
    guardUnsaved(() => void loadPreset(preset))
  }

  const loadPreset = async (preset: Preset) => {
    if (!rig || !context) {
      setError('Power on before loading a preset.')
      return
    }
    setTask(preset.id)
    setError(null)
    setMissingAssetsNote(null)
    try {
      const result = await trackRigLoad(applyPreset(context, preset, rig, useGraphStore))
      if (result.missingAssets.length > 0) {
        setMissingAssetsNote(
          `Loaded, but ${result.missingAssets.length} model/IR reference(s) aren't cached on this device: ` +
            result.missingAssets.map((a) => a.name).join(', '),
        )
      }
      // Its place in the list is what is current; one that has none gets the first empty place.
      const placed = bankSlots.indexOf(preset.id)
      const place = placed >= 0 ? placed : bankSlots.findIndex((s) => s == null)
      if (place >= 0) {
        if (placed < 0) setBankSlot(place, preset.id)
        usePresetBankStore.getState().setActive(place)
      } else {
        toast.warning(`Loaded "${preset.name}", but every preset slot is full - not placed`)
      }
      useCurrentPresetStore.getState().setSaved(preset)
      closeManager()
      toast.success(`Loaded "${preset.name}"`)
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setTask(null)
    }
  }

  /** Go to the first free slot, which clears the grid. Nothing is stored until the first Save. */
  const startNew = async () => {
    // Read here, not from the render: saving the old rig first may have taken a slot.
    const slot = usePresetBankStore.getState().slots.findIndex((s) => s == null)
    if (slot < 0) {
      setError('Every preset slot is full. Delete a preset to start a new one.')
      return
    }
    setTask('new')
    setError(null)
    setMissingAssetsNote(null)
    try {
      await SceneNavigator.goToPreset(slot)
      closeManager()
      toast.info('New preset', {
        description: `Add blocks, then press SAVE to keep it in preset slot ${slot + 1}`,
      })
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setTask(null)
    }
  }

  const handlePlace = (preset: Preset) => {
    const firstEmpty = bankSlots.findIndex((s) => s == null)
    if (firstEmpty < 0) {
      setError('No free preset bank slots.')
      return
    }
    setBankSlot(firstEmpty, preset.id)
    toast.info(`Placed "${preset.name}"`, { description: `Preset slot ${firstEmpty + 1}` })
  }

  const startRename = (bankSlot: number) => {
    const id = bankSlots[bankSlot]
    if (!id) return
    setRenamingSlot(bankSlot)
    setRenameValue(presetsById.get(id)?.name ?? '')
  }

  const commitRename = async (bankSlot: number) => {
    const id = bankSlots[bankSlot]
    setRenamingSlot(null)
    if (!id) return
    const trimmed = renameValue.trim()
    if (!trimmed) return
    const existing = await getPreset(id)
    if (existing) {
      const renamed = { ...existing, name: trimmed, updatedAt: Date.now() }
      await savePreset(renamed)
      refreshCurrent(renamed)
      await refresh()
      toast.info(`Renamed to "${trimmed}"`)
    }
  }

  const startTagging = (slot: number, preset: Preset) => {
    setTaggingSlot(slot)
    setTagsValue(preset.tags.join(', '))
  }

  const commitTags = async (slot: number) => {
    const id = bankSlots[slot]
    setTaggingSlot(null)
    const existing = id ? await getPreset(id) : null
    if (!existing) return
    const tags = [...new Set(tagsValue.split(',').map((tag) => tag.trim()))].filter(Boolean)
    if (tags.join() === existing.tags.join()) return
    const updated = { ...existing, tags, updatedAt: Date.now() }
    await savePreset(updated)
    refreshCurrent(updated)
    await refresh()
  }

  const moveHere = (slot: number) => {
    if (movingSlot !== null) usePresetBankStore.getState().swapSlots(movingSlot, slot)
    setMovingSlot(null)
  }

  const handleToggleFavorite = async (preset: Preset) => {
    const updated = { ...preset, favorite: !preset.favorite, updatedAt: Date.now() }
    await savePreset(updated)
    refreshCurrent(updated)
    await refresh()
  }

  const handleImportFile = async (file: File) => {
    setTask('import')
    setImporting(file.name)
    setError(null)
    try {
      const imported = await readPresetFromFile(file)
      await savePreset(imported)
      const place = bankSlots.findIndex((id) => id == null)
      if (place >= 0) setBankSlot(place, imported.id)
      await refresh()
      toast.success(`Imported "${imported.name}"`, {
        description:
          place >= 0 ? `Placed in preset slot ${place + 1}` : 'No free bank slot - kept unplaced',
      })
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setTask(null)
      setImporting(null)
    }
  }

  const renderName = (preset: Preset) => (
    <span className={`${styles.rowName} ${preset.id === loadedId ? styles.loadedName : ''}`}>
      {preset.name}
    </span>
  )

  const renderLoadButton = (preset: Preset) => {
    const loaded = preset.id === loadedId
    return (
      <HardwareButton
        size="small"
        label={loaded ? 'Loaded' : 'Load'}
        ariaLabel={loaded ? `${preset.name} is loaded` : `Load ${preset.name}`}
        loading={task === preset.id}
        disabled={busy || loaded}
        onClick={() => void handleLoad(preset)}
      />
    )
  }

  const renderBankSlotRow = (slot: number) => {
    const presetId = bankSlots[slot]
    const preset = presetId ? (presetsById.get(presetId) ?? null) : null
    return (
      <div key={slot} className={styles.row}>
        <span className={styles.slotIndex}>{String(slot + 1).padStart(3, '0')}</span>
        {savingSlot === slot ? (
          <InputField
            autoFocus
            className={styles.nameInput}
            placeholder="Preset name"
            value={saveName}
            onChange={(e) => setSaveName(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') void commitSave(slot)
              if (e.key === 'Escape') setSavingSlot(null)
            }}
            onBlur={() => void commitSave(slot)}
          />
        ) : renamingSlot === slot ? (
          <InputField
            autoFocus
            className={styles.nameInput}
            value={renameValue}
            onChange={(e) => setRenameValue(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') void commitRename(slot)
              if (e.key === 'Escape') setRenamingSlot(null)
            }}
            onBlur={() => void commitRename(slot)}
          />
        ) : taggingSlot === slot ? (
          <InputField
            autoFocus
            className={styles.nameInput}
            aria-label={`Tags for ${preset?.name ?? 'preset'}`}
            placeholder="Tags, separated by commas"
            value={tagsValue}
            onChange={(e) => setTagsValue(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') void commitTags(slot)
              if (e.key === 'Escape') setTaggingSlot(null)
            }}
            onBlur={() => void commitTags(slot)}
          />
        ) : preset ? (
          <div className={styles.rowInfo}>
            {renderName(preset)}
            <span className={styles.rowMeta}>
              {preset.blocks.length} block{preset.blocks.length === 1 ? '' : 's'}
              {preset.tags.length > 0 ? ` · ${preset.tags.join(', ')}` : ''}
            </span>
          </div>
        ) : (
          <div className={styles.rowInfo}>
            <span className={`${styles.rowName} ${styles.emptySlot}`}>Empty</span>
          </div>
        )}
        <div className={styles.rowActions}>
          {movingSlot !== null ? (
            <HardwareButton
              size="small"
              label={movingSlot === slot ? 'Cancel' : preset ? 'Swap' : 'Move here'}
              ariaLabel={
                movingSlot === slot
                  ? 'Cancel moving'
                  : preset
                    ? `Swap with ${preset.name}`
                    : `Move to slot ${slot + 1}`
              }
              onClick={() => moveHere(slot)}
            />
          ) : preset ? (
            isMobile ? (
              <>
                {renderLoadButton(preset)}
                <HardwareButton
                  size="small"
                  label="•••"
                  ariaLabel={`Actions for ${preset.name}`}
                  onClick={() => setActionSheetTarget({ slot, preset })}
                />
              </>
            ) : (
              <>
                {renderLoadButton(preset)}
                <HardwareButton
                  size="small"
                  label="Save"
                  ariaLabel={`Save current rig into slot ${slot + 1}`}
                  title="Replace this slot's preset with the current rig"
                  disabled={busy || !rig}
                  onClick={() => startSave(slot)}
                />
                <HardwareButton
                  size="small"
                  label="Rename"
                  ariaLabel={`Rename ${preset.name}`}
                  onClick={() => startRename(slot)}
                />
                <HardwareButton
                  size="small"
                  label="Tags"
                  ariaLabel={`Edit tags of ${preset.name}`}
                  onClick={() => startTagging(slot, preset)}
                />
                <HardwareButton
                  size="small"
                  label="Move"
                  ariaLabel={`Move ${preset.name}`}
                  title="Swap places with another preset or an empty slot"
                  onClick={() => setMovingSlot(slot)}
                />
                <HardwareButton
                  size="small"
                  label="Export"
                  ariaLabel={`Export ${preset.name}`}
                  onClick={() => exportPreset(preset)}
                />
                <HardwareButton
                  size="small"
                  label="Delete"
                  variant="danger"
                  ariaLabel={`Delete ${preset.name}`}
                  disabled={busy}
                  onClick={() => requestDelete(slot, presetId!, preset.name)}
                />
                <HardwareButton
                  size="small"
                  label={preset.favorite ? '★' : '☆'}
                  icon={preset.favorite ? <StarIcon /> : <StarOutlineIcon />}
                  iconOnly
                  active={!!preset.favorite}
                  ariaLabel={
                    preset.favorite ? `Unfavorite ${preset.name}` : `Favorite ${preset.name}`
                  }
                  title={preset.favorite ? 'Unfavorite' : 'Favorite'}
                  onClick={() => void handleToggleFavorite(preset)}
                />
              </>
            )
          ) : (
            rig && (
              <HardwareButton
                size="small"
                label="Save"
                ariaLabel={`Save current rig into slot ${slot + 1}`}
                title="Save the current rig into this slot"
                loading={task === `slot-${slot}`}
                disabled={busy}
                onClick={() => startSave(slot)}
              />
            )
          )}
        </div>
      </div>
    )
  }

  const renderUnplaced = () =>
    visibleUnplaced.length > 0 && (
      <>
        <p className={styles.sectionHeading}>Unplaced</p>
        {visibleUnplaced.map((preset) => (
          <div key={preset.id} className={styles.row}>
            <span className={styles.slotIndex}>—</span>
            <div className={styles.rowInfo}>
              {renderName(preset)}
              <span className={styles.rowMeta}>
                {preset.blocks.length} block{preset.blocks.length === 1 ? '' : 's'}
                {preset.tags.length > 0 ? ` · ${preset.tags.join(', ')}` : ''}
              </span>
            </div>
            <div className={styles.rowActions}>
              {isMobile ? (
                <>
                  {renderLoadButton(preset)}
                  <HardwareButton
                    size="small"
                    label="•••"
                    ariaLabel={`Actions for ${preset.name}`}
                    onClick={() => setActionSheetTarget({ slot: null, preset })}
                  />
                </>
              ) : (
                <>
                  <HardwareButton
                    size="small"
                    label="Place"
                    ariaLabel={`Place ${preset.name}`}
                    title="Put this preset in the first free bank slot"
                    onClick={() => handlePlace(preset)}
                  />
                  {renderLoadButton(preset)}
                  <HardwareButton
                    size="small"
                    label="Export"
                    ariaLabel={`Export ${preset.name}`}
                    onClick={() => exportPreset(preset)}
                  />
                  <HardwareButton
                    size="small"
                    label={preset.favorite ? '★' : '☆'}
                    icon={preset.favorite ? <StarIcon /> : <StarOutlineIcon />}
                    iconOnly
                    active={!!preset.favorite}
                    ariaLabel={
                      preset.favorite ? `Unfavorite ${preset.name}` : `Favorite ${preset.name}`
                    }
                    title={preset.favorite ? 'Unfavorite' : 'Favorite'}
                    onClick={() => void handleToggleFavorite(preset)}
                  />
                  <HardwareButton
                    size="small"
                    label="Delete"
                    variant="danger"
                    ariaLabel={`Delete ${preset.name}`}
                    disabled={busy}
                    onClick={() => requestDelete(null, preset.id, preset.name)}
                  />
                </>
              )}
            </div>
          </div>
        ))}
      </>
    )

  return (
    <>
      <Dialog
        open={true}
        onClose={closeManager}
        title="PRESETS"
        width="min(860px, 92vw)"
        maxHeight="min(80svh, 720px)"
        zIndex={300}
        mobilePresentation="fullscreen"
        loading={importing === null ? null : { message: `Importing ${importing}` }}
        headerActions={
          <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
            <HardwareButton
              size="small"
              // A phone has no room for the longer label beside the title.
              label={isMobile ? 'NEW' : 'NEW PRESET'}
              ariaLabel="New preset"
              title={
                rig
                  ? 'Start with an empty grid in the first free slot'
                  : 'Power on to start a new preset'
              }
              loading={task === 'new'}
              disabled={busy || !rig}
              onClick={() => guardUnsaved(() => void startNew())}
            />
            <HardwareButton
              size="small"
              label="AI BUILDER"
              title="Generate a rig preset from text using free local WebGPU AI"
              onClick={() => {
                closeManager()
                useAiRigStore.getState().openDialog()
              }}
            />
            <HardwareButton
              size="small"
              icon={<HelpIcon size={14} />}
              iconOnly
              label="Tour this dialog"
              title="Tour presets & scenes"
              onClick={() => void startTour('scenes-presets')}
            />
          </div>
        }
      >
        <div className={styles.toolbar}>
          <div className={styles.filterBar} data-tour="presets-search">
            <InputField
              type="search"
              className={styles.filterInput}
              placeholder="Filter presets"
              aria-label="Filter presets"
              value={filterQuery}
              onChange={(e) => setFilterQuery(e.target.value)}
            />
            <HardwareButton
              size="small"
              label={filledOnly ? 'Used only' : 'All slots'}
              active={filledOnly}
              onClick={() => setFilledOnly((v) => !v)}
            />
          </div>
          <div className={styles.saveRow} data-tour="presets-io">
            <HardwareButton
              size="small"
              label="Save Current"
              title="Save the current rig as a new preset in the first free slot"
              onClick={() => {
                setNewName('')
                setNamingNew(true)
              }}
              loading={task === 'save'}
              disabled={busy || !rig}
            />
            <input
              ref={fileInputRef}
              type="file"
              accept="application/json"
              className="srOnly"
              onChange={(e) => {
                const file = e.target.files?.[0]
                if (file) void handleImportFile(file)
                e.target.value = ''
              }}
            />
            <HardwareButton
              size="small"
              label="Import"
              onClick={() => fileInputRef.current?.click()}
              disabled={busy}
            />
          </div>
        </div>

        {!rig && <p className={styles.hint}>Power on to save the current grid as a preset.</p>}
        {movingSlot !== null && (
          <p className={styles.hint} role="status">
            Choose the new place for "{presetsById.get(bankSlots[movingSlot] ?? '')?.name}". A
            preset already there takes slot {movingSlot + 1}.
          </p>
        )}
        {error && <p className={styles.error}>{error}</p>}
        {missingAssetsNote && <p className={styles.hint}>{missingAssetsNote}</p>}

        <div className={styles.list} data-tour="presets-list">
          {visibleBankSlots.map((slot) => renderBankSlotRow(slot))}
          {renderUnplaced()}
        </div>
      </Dialog>

      {displayActionSheet && (
        <BottomSheet
          open={actionSheetTarget !== null}
          onClose={() => setActionSheetTarget(null)}
          title={displayActionSheet.preset.name}
          zIndex={350}
        >
          <div className={styles.sheetActions}>
            <HardwareButton
              label={displayActionSheet.preset.id === loadedId ? 'Loaded' : 'Load'}
              fullWidth
              disabled={busy || displayActionSheet.preset.id === loadedId}
              onClick={() => {
                const targetPreset = displayActionSheet.preset
                setActionSheetTarget(null)
                void handleLoad(targetPreset)
              }}
            />
            {displayActionSheet.slot !== null && rig && (
              <HardwareButton
                label="Overwrite with current rig"
                fullWidth
                disabled={busy}
                onClick={() => {
                  const slot = displayActionSheet.slot!
                  setActionSheetTarget(null)
                  startSave(slot)
                }}
              />
            )}
            {displayActionSheet.slot !== null && (
              <HardwareButton
                label="Rename"
                fullWidth
                onClick={() => {
                  const slot = displayActionSheet.slot!
                  setActionSheetTarget(null)
                  startRename(slot)
                }}
              />
            )}
            {displayActionSheet.slot !== null && (
              <>
                <HardwareButton
                  label="Edit tags"
                  fullWidth
                  onClick={() => {
                    const { slot, preset } = displayActionSheet
                    setActionSheetTarget(null)
                    startTagging(slot!, preset)
                  }}
                />
                <HardwareButton
                  label="Move"
                  fullWidth
                  onClick={() => {
                    setMovingSlot(displayActionSheet.slot)
                    setActionSheetTarget(null)
                  }}
                />
              </>
            )}
            {displayActionSheet.slot === null && (
              <HardwareButton
                label="Place in bank"
                fullWidth
                onClick={() => {
                  const preset = displayActionSheet.preset
                  setActionSheetTarget(null)
                  handlePlace(preset)
                }}
              />
            )}
            <HardwareButton
              label={
                displayActionSheet.preset.favorite ? 'Remove from favorites' : 'Add to favorites'
              }
              active={!!displayActionSheet.preset.favorite}
              fullWidth
              onClick={() => {
                const preset = displayActionSheet.preset
                setActionSheetTarget(null)
                void handleToggleFavorite(preset)
              }}
            />
            <HardwareButton
              label="Export JSON"
              fullWidth
              onClick={() => {
                const preset = displayActionSheet.preset
                setActionSheetTarget(null)
                exportPreset(preset)
              }}
            />
            <HardwareButton
              label="Delete"
              variant="danger"
              fullWidth
              disabled={busy}
              onClick={() => {
                const { slot, preset } = displayActionSheet
                setActionSheetTarget(null)
                requestDelete(slot, preset.id, preset.name)
              }}
            />
          </div>
        </BottomSheet>
      )}

      {savingDialogs}

      <Dialog
        open={namingNew}
        onClose={() => setNamingNew(false)}
        title="Save preset"
        zIndex={400}
        mobilePresentation="sheet"
      >
        <form
          className={styles.nameForm}
          onSubmit={(e) => {
            e.preventDefault()
            void handleSave()
          }}
        >
          <InputField
            autoFocus
            type="text"
            className={styles.nameInput}
            placeholder="Preset name"
            aria-label="Preset name"
            value={newName}
            onChange={(e) => setNewName(e.target.value)}
          />
          <HardwareButton label="SAVE" type="submit" />
        </form>
      </Dialog>

      {displayConfirm && (
        <Dialog
          open={confirm !== null}
          title={displayConfirm.kind === 'delete' ? 'DELETE PRESET' : 'OVERWRITE PRESET'}
          onClose={() => setConfirm(null)}
          width="min(380px, 90vw)"
          zIndex={400}
          mobilePresentation="sheet"
        >
          <p className={styles.hint}>
            {displayConfirm.kind === 'delete'
              ? `Delete "${displayConfirm.name}"` +
                (displayConfirm.slot != null
                  ? ` from preset slot ${displayConfirm.slot + 1}`
                  : '') +
                '? This cannot be undone.'
              : `Preset slot ${displayConfirm.slot + 1} already holds "${displayConfirm.name}". Replace it with the current rig?`}
          </p>
          <div className={styles.confirmRow}>
            <OutlineButton onClick={() => setConfirm(null)} disabled={busy}>
              Cancel
            </OutlineButton>
            <HardwareButton
              label={displayConfirm.kind === 'delete' ? 'Delete' : 'Overwrite'}
              variant="danger"
              onClick={() => void handleConfirm()}
              loading={task === 'confirm'}
            />
          </div>
        </Dialog>
      )}
    </>
  )
}
