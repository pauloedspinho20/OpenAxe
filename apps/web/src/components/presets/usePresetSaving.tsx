import { useRef, useState, type ReactNode } from 'react'
import { Dialog, HardwareButton, HardwareSwitch, InputField, toast } from '@openaxe/ui'
import type { GraphRig } from '../../engine/GraphRig'
import { capturePreset } from '../../presets/capture'
import { savePreset } from '../../presets/presetStore'
import { hasUnsavedChanges } from '../../presets/unsavedChanges'
import { useCurrentPresetStore } from '../../state/currentPresetStore'
import { useGraphStore } from '../../state/graphStore'
import { usePresetBankStore } from '../../state/presetBankStore'
import { useSettingsStore } from '../../state/settingsStore'
import styles from './usePresetSaving.module.css'

export interface PresetSavingOptions {
  /** Makes a new preset, now in this bank slot, the current one. Returns where it went, for the message. */
  place: (bankSlot: number) => string
  /** The slot a new preset should take if it is free; otherwise it takes the first free one. */
  preferredSlot?: number
  onSaved?: () => void | Promise<void>
  /** Stacking order for the prompt dialogs when opened over another dialog. */
  zIndex?: number
}

export interface PresetSaving {
  isDirty: boolean
  saveBusy: boolean
  saveTitle: string
  saveCurrent: () => Promise<boolean>
  /**
   * Run a preset switch, first asking what to do with unsaved edits - unless
   * the user turned that question off (Settings → General), in which case the
   * edits are discarded, as DISCARD would.
   */
  guardUnsaved: (action: () => void) => void
  /** Render these once: the unsaved-changes question and the name for a new preset. */
  dialogs: ReactNode
}

/** Saving the current preset, and asking about unsaved edits before leaving it. */
export function usePresetSaving(
  rig: GraphRig | null,
  { place, preferredSlot, onSaved, zIndex }: PresetSavingOptions,
): PresetSaving {
  const saved = useCurrentPresetStore((s) => s.saved)
  const switching = useCurrentPresetStore((s) => s.switching)
  const warnUnsavedPreset = useSettingsStore((s) => s.warnUnsavedPreset)
  const [saveBusy, setSaveBusy] = useState(false)
  const [namingOpen, setNamingOpen] = useState(false)
  const [confirmOpen, setConfirmOpen] = useState(false)
  const [dontAskAgain, setDontAskAgain] = useState(false)
  const [newName, setNewName] = useState('')
  // Preset switch waiting on the user's decision about unsaved edits.
  const pendingRef = useRef<(() => void) | null>(null)
  // Recomputed in the selector so the bar only re-renders when dirty state flips.
  const isDirty = useGraphStore((s) => hasUnsavedChanges(rig, saved, switching, s.blocks.length))

  const finishPending = () => {
    const action = pendingRef.current
    pendingRef.current = null
    action?.()
  }

  const cancelPending = () => {
    pendingRef.current = null
    setConfirmOpen(false)
  }

  const saveNew = async (): Promise<boolean> => {
    if (!rig) return false
    const bank = usePresetBankStore.getState()
    const slot =
      preferredSlot !== undefined && bank.slots[preferredSlot] == null
        ? preferredSlot
        : bank.slots.findIndex((s) => s == null)
    if (slot < 0) {
      toast.warning('Every preset slot is full', {
        description: 'Free one in the Presets library first.',
      })
      return false
    }
    const name = newName.trim() || `Preset ${slot + 1}`
    setSaveBusy(true)
    try {
      const created = capturePreset(crypto.randomUUID(), name, rig, useGraphStore, { tags: [] })
      await savePreset(created)
      bank.setSlot(slot, created.id)
      const description = place(slot)
      useCurrentPresetStore.getState().setSaved(created)
      await onSaved?.()
      setNamingOpen(false)
      setNewName('')
      finishPending()
      toast.success(`Saved "${created.name}"`, { description })
      return true
    } finally {
      setSaveBusy(false)
    }
  }

  const saveCurrent = async (): Promise<boolean> => {
    if (!rig) return false
    if (!saved) {
      setNewName('')
      setNamingOpen(true)
      return false
    }
    setSaveBusy(true)
    try {
      const updated = capturePreset(saved.id, saved.name, rig, useGraphStore, {
        tags: saved.tags,
        favorite: saved.favorite,
        createdAt: saved.createdAt,
      })
      await savePreset(updated)
      useCurrentPresetStore.getState().setSaved(updated)
      await onSaved?.()
      toast.success(`Saved changes to "${updated.name}"`)
      return true
    } finally {
      setSaveBusy(false)
    }
  }

  const guardUnsaved = (action: () => void) => {
    if (!isDirty || !warnUnsavedPreset) {
      action()
      return
    }
    pendingRef.current = action
    setDontAskAgain(false)
    setConfirmOpen(true)
  }

  const handleConfirmSave = async () => {
    setConfirmOpen(false)
    if (!saved) {
      // Empty slot: needs a name first; the switch continues once it's saved.
      setNewName('')
      setNamingOpen(true)
      return
    }
    if (await saveCurrent()) finishPending()
    else pendingRef.current = null
  }

  const saveTitle = !rig
    ? 'Power on to save'
    : !saved
      ? isDirty
        ? 'Save the grid as a new preset in this slot'
        : 'Add a block to save a new preset'
      : isDirty
        ? 'Save changes to the current preset'
        : 'No changes to save'

  const dialogs = (
    <>
      <Dialog
        open={confirmOpen}
        onClose={cancelPending}
        title="Unsaved changes"
        zIndex={zIndex}
        mobilePresentation="sheet"
      >
        <p>
          {saved
            ? `"${saved.name}" has changes that haven't been saved.`
            : 'This slot has a rig that has not been saved as a preset.'}{' '}
          Switching presets will lose them.
        </p>
        {/* Only DISCARD honours this: turning the warning off means "switch and
            discard", so saving or cancelling must not quietly change it. */}
        <HardwareSwitch
          labelPosition="left"
          label="Don't ask again"
          checked={dontAskAgain}
          onChange={setDontAskAgain}
        />
        {dontAskAgain && (
          <p className={styles.confirmHint}>
            Applies when you discard. Turn the warning back on in Settings → General.
          </p>
        )}
        <div className={styles.nameForm}>
          <HardwareButton label="CANCEL" onClick={cancelPending} fullWidth />
          <HardwareButton
            label="DISCARD"
            variant="danger"
            fullWidth
            onClick={() => {
              if (dontAskAgain) useSettingsStore.getState().setWarnUnsavedPreset(false)
              setConfirmOpen(false)
              finishPending()
            }}
          />
          <HardwareButton
            label={saved ? 'SAVE & SWITCH' : 'SAVE'}
            variant="accent"
            fullWidth
            disabled={saveBusy}
            onClick={() => void handleConfirmSave()}
          />
        </div>
      </Dialog>

      <Dialog
        open={namingOpen}
        onClose={() => {
          setNamingOpen(false)
          pendingRef.current = null
        }}
        title="Save preset"
        zIndex={zIndex}
        mobilePresentation="sheet"
      >
        <form
          className={styles.nameForm}
          onSubmit={(e) => {
            e.preventDefault()
            void saveNew()
          }}
        >
          <InputField
            autoFocus
            type="text"
            className={styles.renameInput}
            placeholder="Preset name"
            aria-label="Preset name"
            value={newName}
            onChange={(e) => setNewName(e.target.value)}
          />
          <HardwareButton label="SAVE" onClick={() => void saveNew()} disabled={saveBusy} />
        </form>
      </Dialog>
    </>
  )

  return { isDirty, saveBusy, saveTitle, saveCurrent, guardUnsaved, dialogs }
}
