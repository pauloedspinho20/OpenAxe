import { useState } from 'react'
import { ChevronLeftIcon, ChevronRightIcon, Dialog, HardwareButton } from '@openaxe/ui'
import type { GraphRig } from '../../../engine/GraphRig'
import { SceneNavigator } from '../../../scenes/sceneNavigator'
import { useCurrentPresetStore } from '../../../state/currentPresetStore'
import { useGraphStore } from '../../../state/graphStore'
import { usePresetBankStore } from '../../../state/presetBankStore'
import { usePresetManager } from '../../../state/presetManager'
import { useAiRigStore } from '../../../ai/aiStore'
import { useShortcutAction } from '../../../shortcuts/useAppShortcuts'
import { usePresetSaving } from '../usePresetSaving'
import styles from './PresetBar.module.css'

/**
 * The current preset, by number and name, with the ones either side of it, the full
 * list, Revert and Save (issue #712). The left half of RigBar; the preset's eight scenes
 * are the right one.
 */
export function PresetBar({ rig }: { rig: GraphRig | null }) {
  const hydrated = usePresetBankStore((s) => s.hydrated)
  // Read so the bar follows the active slot; the navigator resolves the first one.
  usePresetBankStore((s) => s.active)
  const switching = useCurrentPresetStore((s) => s.switching)
  const saved = useCurrentPresetStore((s) => s.saved)
  const openLibrary = usePresetManager((s) => s.openManager)
  const openAiBuilder = useAiRigStore((s) => s.openDialog)
  const [reverting, setReverting] = useState(false)
  const active = SceneNavigator.getActivePreset()
  const { isDirty, saveBusy, saveTitle, saveCurrent, guardUnsaved, dialogs } = usePresetSaving(
    rig,
    {
      preferredSlot: active,
      place: (slot) => {
        usePresetBankStore.getState().setActive(slot)
        return `Placed in preset slot ${slot + 1}`
      },
    },
  )
  const goPrevious = () => guardUnsaved(() => void SceneNavigator.prevPreset())
  const goNext = () => guardUnsaved(() => void SceneNavigator.nextPreset())
  useShortcutAction('prevPreset', { run: goPrevious })
  useShortcutAction('nextPreset', { run: goNext })
  if (!hydrated) return null

  const number = String(active + 1).padStart(3, '0')
  const name = saved?.name ?? 'Empty'
  const revert = () => {
    setReverting(false)
    const scene = useGraphStore.getState().activeScene
    void SceneNavigator.reloadActive()
    void SceneNavigator.selectPresetScene(scene)
  }

  return (
    <div
      className={styles.bar}
      role="group"
      aria-label="Preset"
      data-unsaved={isDirty || undefined}
    >
      <div className={styles.browse}>
        <HardwareButton
          size="small"
          label="PRESETS"
          onClick={openLibrary}
          title="Browse, save as new, import, export or delete presets (P)"
        />
        <HardwareButton
          size="small"
          label="AI RIG"
          onClick={openAiBuilder}
          title="Build a rig preset from text using free local WebGPU AI"
        />
        <HardwareButton
          size="small"
          iconOnly
          icon={<ChevronLeftIcon size={14} />}
          label="Previous preset"
          title="Previous preset ([)"
          onClick={goPrevious}
        />
        <HardwareButton
          size="small"
          iconOnly
          icon={<ChevronRightIcon size={14} />}
          label="Next preset"
          title="Next preset (])"
          onClick={goNext}
        />
      </div>
      <span
        className={`${styles.name} ${switching ? styles.loading : ''}`}
        title={name}
        aria-label={`Current preset: ${number} ${name}${isDirty ? ' (unsaved changes)' : ''}`}
      >
        <span className={styles.number}>{number}</span> {name}
      </span>
      {!rig && <span className={`label ${styles.hint}`}>Power on to hear preset changes</span>}
      <div className={styles.actions} data-tour="scene-save">
        <HardwareButton
          size="small"
          label="REVERT"
          disabled={!isDirty || !saved || saveBusy}
          onClick={() => setReverting(true)}
          title="Go back to the last saved version of this preset"
        />
        <HardwareButton
          size="small"
          label="SAVE"
          variant={isDirty ? 'accent' : 'default'}
          loading={saveBusy}
          disabled={!isDirty}
          onClick={() => void saveCurrent()}
          title={saveTitle}
        />
      </div>

      <Dialog
        open={reverting}
        onClose={() => setReverting(false)}
        title="Revert preset"
        mobilePresentation="sheet"
      >
        <p>
          Go back to the last saved version of "{name}"? Unsaved changes in all eight scenes are
          lost.
        </p>
        <div className={styles.confirm}>
          <HardwareButton label="CANCEL" fullWidth onClick={() => setReverting(false)} />
          <HardwareButton label="REVERT PRESET" variant="danger" fullWidth onClick={revert} />
        </div>
      </Dialog>
      {dialogs}
    </div>
  )
}
