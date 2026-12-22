import { useEffect, useRef } from 'react'
import { useSceneManager } from '../../../state/sceneManager'
import { useSceneStore } from '../../../state/sceneStore'
import { SceneNavigator } from '../../../scenes/sceneNavigator'
import { SLOTS_PER_SCENE } from '../../../scenes/types'
import { Dialog, HardwareButton, HelpIcon, InputField, toast } from '@openaxe/ui'
import { startTour } from '../../../onboarding/tourRunner'
import styles from './SceneManager.module.css'

export function SceneManager() {
  const open = useSceneManager((s) => s.open)
  const closeManager = useSceneManager((s) => s.closeManager)
  const scenes = useSceneStore((s) => s.scenes)
  const activeScene = useSceneStore((s) => s.activeScene)
  const renameScene = useSceneStore((s) => s.renameScene)
  const activeRowRef = useRef<HTMLDivElement>(null)
  // Names as they were when the dialog opened - rename is applied on every
  // keystroke, so the toast fires once on blur/commit instead of per key.
  const originalNamesRef = useRef<Map<number, string>>(new Map())

  useEffect(() => {
    if (!open) return
    originalNamesRef.current = new Map(scenes.map((s) => [s.index, s.name]))
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') closeManager()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, closeManager])

  useEffect(() => {
    if (open) activeRowRef.current?.scrollIntoView?.({ block: 'center' })
  }, [open])

  const handleRenameBlur = (index: number, value: string) => {
    const original = originalNamesRef.current.get(index)
    if (original !== undefined && original !== value) {
      toast.info(`Renamed scene ${index + 1}${value ? ` to "${value}"` : ''}`)
    }
  }

  return (
    <Dialog
      open={open}
      onClose={closeManager}
      title="SCENES"
      width="min(560px, 90vw)"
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
      <div className={styles.list} data-tour="scenes-list">
        {scenes.map((scene) => {
          const filled = scene.slots.filter((s) => s != null).length
          const isActive = scene.index === activeScene
          return (
            <div
              key={scene.index}
              ref={isActive ? activeRowRef : undefined}
              className={`${styles.row} ${isActive ? styles.rowActive : ''}`}
            >
              <span className={styles.sceneIndex}>{String(scene.index + 1).padStart(2, '0')}</span>
              <InputField
                type="text"
                className={styles.nameInput}
                placeholder={`Scene ${scene.index + 1}`}
                value={scene.name}
                onChange={(e) => renameScene(scene.index, e.target.value)}
                onBlur={(e) => handleRenameBlur(scene.index, e.target.value)}
              />
              <span className={styles.rowMeta}>
                {filled}/{SLOTS_PER_SCENE} slots
              </span>
              <HardwareButton
                size="small"
                label="Jump"
                className={styles.jumpBtn}
                ariaLabel={`Jump to scene ${scene.index + 1}`}
                onClick={() => {
                  void SceneNavigator.goToScene(scene.index, { source: 'ui' })
                  closeManager()
                  toast.info(`Jumped to scene ${scene.index + 1}`)
                }}
              />
            </div>
          )
        })}
      </div>
    </Dialog>
  )
}
