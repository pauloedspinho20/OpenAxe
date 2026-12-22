import { useEffect, useMemo, useRef, useState } from 'react'
import { usePresetManager } from '../../../state/presetManager'
import { useGraphStore } from '../../../state/graphStore'
import { useSceneStore } from '../../../state/sceneStore'
import { useCurrentPresetStore } from '../../../state/currentPresetStore'
import { usePresetBankStore } from '../../../state/presetBankStore'
import { capturePreset } from '../../../presets/capture'
import { applyPreset } from '../../../presets/apply'
import { deletePreset, getPreset, listPresets, savePreset } from '../../../presets/presetStore'
import { downloadPresetAsFile, readPresetFromFile } from '../../../presets/presetIO'
import { presetScenesEnabled } from '../../../config/presetScenes'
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
  HardwareSwitch,
  toast,
} from '@openaxe/ui'
import { shouldWarnBeforeDiscarding } from '../../../presets/unsavedChanges'
import { useSettingsStore } from '../../../state/settingsStore'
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
  /** Loading `preset` would replace a rig with unsaved edits (`name` is the edited preset, if any). */
  | { kind: 'discard'; preset: Preset; name: string | null }

/**
 * The preset bank surface: a fixed 512-slot grid (see presets/presetBank.ts)
 * where every saved preset lives in a numbered slot, plus the save-as-new /
 * import / export / delete actions around it. Scenes reference bank slots,
 * so in "pick" mode (opened from a scene slot's "PICK" action) each filled
 * slot offers Assign, which points the targeted scene slot at this bank slot.
 * Presets that aren't placed in the bank yet (e.g. imported files, legacy
 * rows) are listed under "Unplaced" and can be placed or assigned from there.
 */
export function PresetManager({ rig, context }: PresetManagerProps) {
  const isMobile = useIsMobile()
  const withScenes = presetScenesEnabled()
  const filterable = isMobile || withScenes
  const open = usePresetManager((s) => s.open)
  const pickTarget = usePresetManager((s) => s.pickTarget)
  const closeManager = usePresetManager((s) => s.closeManager)
  const bankSlots = usePresetBankStore((s) => s.slots)
  const setBankSlot = usePresetBankStore((s) => s.setSlot)
  const [presets, setPresets] = useState<Preset[]>([])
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
  const [dontAskAgain, setDontAskAgain] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [missingAssetsNote, setMissingAssetsNote] = useState<string | null>(null)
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
    if (!filterable || (!filledOnly && !normalizedQuery)) return all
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
  }, [filterable, filledOnly, normalizedQuery, bankSlots, presetsById])
  const visibleUnplaced = useMemo(() => {
    if (!filterable || !normalizedQuery) return unplaced
    return unplaced.filter(
      (preset) =>
        preset.name.toLowerCase().includes(normalizedQuery) ||
        preset.tags.some((t) => t.toLowerCase().includes(normalizedQuery)),
    )
  }, [filterable, normalizedQuery, unplaced])

  if (!open) return null

  const captureCurrent = (
    id: string,
    name: string,
    opts: { tags?: string[]; favorite?: boolean; createdAt?: number } = {},
  ) => capturePreset(id, name, rig!, useGraphStore, opts)

  const handleSave = async () => {
    const name = newName.trim()
    if (!name || !rig) return
    setBusy(true)
    setError(null)
    try {
      const id = crypto.randomUUID()
      const preset = captureCurrent(id, name, { tags: [] })
      await savePreset(preset)
      const firstEmpty = bankSlots.findIndex((s) => s == null)
      if (firstEmpty >= 0) setBankSlot(firstEmpty, id)
      setNewName('')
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
      setBusy(false)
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
    setBusy(true)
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
      setBusy(false)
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
    setBusy(true)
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
      setBusy(false)
      setConfirm(null)
    }
  }

  /**
   * Load `preset` into the live rig - first asking, like the preset bar does,
   * when that would throw away unsaved edits (unless the user turned the
   * warning off in Settings → General).
   */
  const handleLoad = async (preset: Preset) => {
    if (rig && context && shouldWarnBeforeDiscarding(rig)) {
      setDontAskAgain(false)
      setConfirm({
        kind: 'discard',
        preset,
        name: useCurrentPresetStore.getState().saved?.name ?? null,
      })
      return
    }
    await loadPreset(preset)
  }

  /** DISCARD & LOAD from the unsaved-changes prompt. */
  const confirmDiscardAndLoad = (preset: Preset) => {
    if (dontAskAgain) useSettingsStore.getState().setWarnUnsavedPreset(false)
    setConfirm(null)
    void loadPreset(preset)
  }

  const loadPreset = async (preset: Preset) => {
    if (!rig || !context) {
      setError('Power on before loading a preset.')
      return
    }
    setBusy(true)
    setError(null)
    setMissingAssetsNote(null)
    try {
      const result = await applyPreset(context, preset, rig, useGraphStore)
      if (result.missingAssets.length > 0) {
        setMissingAssetsNote(
          `Loaded, but ${result.missingAssets.length} model/IR reference(s) aren't cached on this device: ` +
            result.missingAssets.map((a) => a.name).join(', '),
        )
      }
      // Make the loaded preset part of the current scene slot: point the
      // active scene slot at this preset's bank slot (placing it into the
      // first free slot if it wasn't placed yet), and set it as the baseline
      // the SceneBar's Save button diffs against.
      const bankSlot = bankSlots.indexOf(preset.id)
      const { activeScene, activeSlot } = useSceneStore.getState()
      const makeCurrent = (slot: number) => {
        if (presetScenesEnabled()) usePresetBankStore.getState().setActive(slot)
        else useSceneStore.getState().assignSlot(activeScene, activeSlot, slot)
      }
      if (bankSlot >= 0) {
        makeCurrent(bankSlot)
      } else {
        const firstEmpty = bankSlots.findIndex((s) => s == null)
        if (firstEmpty >= 0) {
          setBankSlot(firstEmpty, preset.id)
          makeCurrent(firstEmpty)
        } else {
          toast.warning(
            `Loaded "${preset.name}", but every preset slot is full - not added to the scene`,
          )
        }
      }
      useCurrentPresetStore.getState().setSaved(preset)
      closeManager()
      toast.success(`Loaded "${preset.name}"`)
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setBusy(false)
    }
  }

  /** Pick mode: point the targeted scene slot at an existing bank slot. */
  const handleAssignBankSlot = (bankSlot: number) => {
    if (!pickTarget || bankSlots[bankSlot] == null) return
    useSceneStore.getState().assignSlot(pickTarget.scene, pickTarget.slot, bankSlot)
    closeManager()
    toast.info(
      `Assigned preset slot ${bankSlot + 1} to scene ${pickTarget.scene + 1} · slot ${pickTarget.slot + 1}`,
    )
  }

  /** Pick mode: place an unplaced preset into the first free bank slot, then point the scene slot at it. */
  const handleAssignPreset = (preset: Preset) => {
    if (!pickTarget) return
    const firstEmpty = bankSlots.findIndex((s) => s == null)
    if (firstEmpty < 0) {
      setError('No free preset bank slots.')
      return
    }
    setBankSlot(firstEmpty, preset.id)
    useSceneStore.getState().assignSlot(pickTarget.scene, pickTarget.slot, firstEmpty)
    closeManager()
    toast.info(
      `Assigned "${preset.name}" to scene ${pickTarget.scene + 1} · slot ${pickTarget.slot + 1}`,
    )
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
    setBusy(true)
    setError(null)
    try {
      const preset = await readPresetFromFile(file)
      await savePreset(preset)
      const firstEmpty = bankSlots.findIndex((s) => s == null)
      if (firstEmpty >= 0) setBankSlot(firstEmpty, preset.id)
      await refresh()
      toast.success(`Imported "${preset.name}"`, {
        description:
          firstEmpty >= 0
            ? `Placed in preset slot ${firstEmpty + 1}`
            : 'No free bank slot - kept unplaced',
      })
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setBusy(false)
    }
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
            <span className={styles.rowName}>{preset.name}</span>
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
          ) : pickTarget ? (
            preset ? (
              <HardwareButton
                size="small"
                label="Assign"
                ariaLabel={`Assign ${preset.name}`}
                onClick={() => handleAssignBankSlot(slot)}
              />
            ) : (
              <span className={styles.emptyLabel}>—</span>
            )
          ) : preset ? (
            isMobile ? (
              <>
                <HardwareButton
                  size="small"
                  label="Load"
                  ariaLabel={`Load ${preset.name}`}
                  disabled={busy}
                  onClick={() => void handleLoad(preset)}
                />
                <HardwareButton
                  size="small"
                  label="•••"
                  ariaLabel={`Actions for ${preset.name}`}
                  onClick={() => setActionSheetTarget({ slot, preset })}
                />
              </>
            ) : (
              <>
                <HardwareButton
                  size="small"
                  label="Load"
                  ariaLabel={`Load ${preset.name}`}
                  disabled={busy}
                  onClick={() => void handleLoad(preset)}
                />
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
                {withScenes && (
                  <>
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
                  </>
                )}
                <HardwareButton
                  size="small"
                  label="Export"
                  ariaLabel={`Export ${preset.name}`}
                  onClick={() => downloadPresetAsFile(preset)}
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
              <span className={styles.rowName}>{preset.name}</span>
              <span className={styles.rowMeta}>
                {preset.blocks.length} block{preset.blocks.length === 1 ? '' : 's'}
                {preset.tags.length > 0 ? ` · ${preset.tags.join(', ')}` : ''}
              </span>
            </div>
            <div className={styles.rowActions}>
              {pickTarget ? (
                <HardwareButton
                  size="small"
                  label="Assign"
                  ariaLabel={`Assign ${preset.name}`}
                  onClick={() => handleAssignPreset(preset)}
                />
              ) : isMobile ? (
                <>
                  <HardwareButton
                    size="small"
                    label="Load"
                    ariaLabel={`Load ${preset.name}`}
                    disabled={busy}
                    onClick={() => void handleLoad(preset)}
                  />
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
                  <HardwareButton
                    size="small"
                    label="Load"
                    ariaLabel={`Load ${preset.name}`}
                    disabled={busy}
                    onClick={() => void handleLoad(preset)}
                  />
                  <HardwareButton
                    size="small"
                    label="Export"
                    ariaLabel={`Export ${preset.name}`}
                    onClick={() => downloadPresetAsFile(preset)}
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
        title={
          pickTarget
            ? `ASSIGN TO SCENE ${pickTarget.scene + 1} · SLOT ${pickTarget.slot + 1}`
            : 'PRESETS'
        }
        width={withScenes ? 'min(860px, 92vw)' : 'min(680px, 92vw)'}
        maxHeight="min(80svh, 720px)"
        zIndex={300}
        mobilePresentation="fullscreen"
        headerActions={
          <HardwareButton
            size="small"
            icon={<HelpIcon size={14} />}
            iconOnly
            label="Tour this dialog"
            title="Tour scenes & presets"
            onClick={() => void startTour('scenes-presets')}
          />
        }
      >
        {!pickTarget && (
          <div className={styles.saveRow} data-tour="presets-io">
            <InputField
              type="text"
              className={styles.nameInput}
              placeholder="Preset name"
              value={newName}
              onChange={(e) => setNewName(e.target.value)}
              disabled={busy || !rig}
            />
            <HardwareButton
              label="Save Current"
              onClick={() => void handleSave()}
              disabled={busy || !rig || newName.trim().length === 0}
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
              label="Import"
              onClick={() => fileInputRef.current?.click()}
              disabled={busy}
            />
          </div>
        )}

        {filterable && (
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
        )}

        {!pickTarget && !rig && (
          <p className={styles.hint}>Power on to save the current grid as a preset.</p>
        )}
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
              label="Load"
              fullWidth
              disabled={busy}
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
            {displayActionSheet.slot !== null && withScenes && (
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
                downloadPresetAsFile(preset)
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

      {displayConfirm && (
        <Dialog
          open={confirm !== null}
          title={
            displayConfirm.kind === 'delete'
              ? 'DELETE PRESET'
              : displayConfirm.kind === 'discard'
                ? 'UNSAVED CHANGES'
                : 'OVERWRITE PRESET'
          }
          onClose={() => setConfirm(null)}
          width="min(380px, 90vw)"
          zIndex={400}
          mobilePresentation="sheet"
        >
          {displayConfirm.kind === 'discard' ? (
            <>
              <p className={styles.hint}>
                {displayConfirm.name
                  ? `"${displayConfirm.name}" has changes that haven't been saved.`
                  : 'The current rig has not been saved as a preset.'}{' '}
                Loading "{displayConfirm.preset.name}" will lose them.
              </p>
              {/* Only DISCARD honours this, as in the preset bar's prompt. */}
              <HardwareSwitch
                labelPosition="left"
                label="Don't ask again"
                checked={dontAskAgain}
                onChange={setDontAskAgain}
              />
              <div className={styles.confirmRow}>
                <OutlineButton onClick={() => setConfirm(null)} disabled={busy}>
                  Cancel
                </OutlineButton>
                <HardwareButton
                  label="Discard & Load"
                  variant="danger"
                  onClick={() => confirmDiscardAndLoad(displayConfirm.preset)}
                  disabled={busy}
                />
              </div>
            </>
          ) : (
            <>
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
                  disabled={busy}
                />
              </div>
            </>
          )}
        </Dialog>
      )}
    </>
  )
}
