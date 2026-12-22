import { useState, type CSSProperties } from 'react'
import {
  ContextMenu,
  Dialog,
  HardwareButton,
  HardwareFader,
  toast,
  type ContextMenuAnchor,
} from '@openaxe/ui'
import {
  currentScenes,
  expandPreset,
  MAX_SCENE_LEVEL,
  SCENE_COLORS,
  type SceneColor,
} from '../../../presets/scenes'
import type { PresetScene } from '../../../presets/types'
import { SceneNavigator } from '../../../scenes/sceneNavigator'
import { useCurrentPresetStore } from '../../../state/currentPresetStore'
import { useGraphStore } from '../../../state/graphStore'
import styles from './PresetSceneBar.module.css'

const MIN_DB = -60
const toDb = (level: number) => (level <= 0 ? MIN_DB : Math.max(MIN_DB, 20 * Math.log10(level)))
const fromDb = (db: number) => (db <= MIN_DB ? 0 : Math.min(MAX_SCENE_LEVEL, 10 ** (db / 20)))
const formatDb = (db: number) => (db <= MIN_DB ? 'Off' : `${db > 0 ? '+' : ''}${db.toFixed(1)} dB`)

interface CopiedScene {
  scene: PresetScene
  /** The blocks it was copied from: a scene only fits the preset it belongs to. */
  blockIds: string
}

const idsOf = (blocks: readonly { id: string }[]) =>
  blocks
    .map((b) => b.id)
    .sort()
    .join('|')

/**
 * The eight scenes of the current preset (issue #712). Selecting one changes the
 * sound at once and keeps edits to the one being left. Rename, colour, level, copy,
 * paste and swap are in each scene's menu: right-click, or the Edit button.
 */
export function PresetSceneBar() {
  const scenes = useGraphStore((s) => s.scenes)
  const active = useGraphStore((s) => s.activeScene)
  const blocks = useGraphStore((s) => s.blocks)
  const saved = useCurrentPresetStore((s) => s.saved)
  const [menu, setMenu] = useState<{ scene: number; anchor: ContextMenuAnchor } | null>(null)
  const [editing, setEditing] = useState<number | null>(null)
  const [copied, setCopied] = useState<CopiedScene | null>(null)
  if (!scenes) return null

  const store = useGraphStore.getState
  const label = (i: number) => scenes[i]?.name || `Scene ${i + 1}`
  const target = menu?.scene ?? active
  const canPaste = copied !== null && copied.blockIds === idsOf(blocks)
  const edited = editing === null ? undefined : scenes[editing]

  return (
    <div className={styles.bar} role="group" aria-label="Preset scenes" data-tour="scene-slots">
      <span className={`label ${styles.title}`}>Scene</span>
      <div className={styles.scenes}>
        {scenes.map((scene, i) => (
          <HardwareButton
            key={i}
            size="small"
            className={styles.scene}
            style={
              {
                '--scene-color': scene.color ? SCENE_COLORS[scene.color] : 'transparent',
              } as CSSProperties
            }
            icon={<span className={styles.swatch} aria-hidden="true" />}
            label={scene.name ? `${i + 1} ${scene.name}` : `${i + 1}`}
            ariaLabel={`${i + 1} ${label(i)}`}
            uppercase={false}
            title={label(i)}
            tone="led-on"
            active={i === active}
            onClick={() => void SceneNavigator.selectPresetScene(i)}
            onContextMenu={(e) => {
              e.preventDefault()
              setMenu({ scene: i, anchor: { x: e.clientX, y: e.clientY } })
            }}
          />
        ))}
      </div>
      <HardwareButton
        size="small"
        label="Edit"
        ariaLabel={`Edit ${label(active)}`}
        title="Rename, colour, level, copy, paste or swap this scene"
        onClick={(e) => {
          const box = e.currentTarget.getBoundingClientRect()
          setMenu({ scene: active, anchor: { x: box.left, y: box.bottom } })
        }}
      />

      <ContextMenu
        open={menu !== null}
        anchor={menu?.anchor ?? null}
        label={`${label(target)} actions`}
        onClose={() => setMenu(null)}
        items={[
          {
            id: 'edit',
            label: 'Name, colour and level',
            onSelect: () => setEditing(target),
          },
          {
            id: 'copy',
            label: 'Copy scene',
            onSelect: () => {
              const state = store()
              if (!state.scenes) return
              const scene = currentScenes({ ...state, scenes: state.scenes })[target]!
              setCopied({ scene, blockIds: idsOf(state.blocks) })
              toast.info(`Copied ${label(target)}`)
            },
          },
          {
            id: 'paste',
            label: 'Paste scene',
            disabled: !canPaste,
            title:
              copied && !canPaste
                ? 'The copied scene has different blocks from this preset'
                : 'Replaces this scene',
            onSelect: () => copied && store().pasteScene(target, copied.scene),
          },
          {
            id: 'revert',
            label: 'Revert scene',
            disabled: !saved,
            title: 'Go back to the last saved version of this scene',
            onSelect: () =>
              saved && store().pasteScene(target, expandPreset(saved).scenes[target]!),
          },
          ...(target === active
            ? []
            : [
                {
                  id: 'swap',
                  label: `Swap with ${label(active)}`,
                  onSelect: () => store().swapScenes(target, active),
                },
              ]),
        ]}
      />

      <Dialog
        open={edited !== undefined}
        onClose={() => setEditing(null)}
        title={editing === null ? '' : `Scene ${editing + 1}`}
        mobilePresentation="sheet"
      >
        {editing !== null && edited && (
          <form
            className={styles.form}
            onSubmit={(e) => {
              e.preventDefault()
              setEditing(null)
            }}
          >
            <input
              autoFocus
              type="text"
              className={styles.name}
              maxLength={24}
              placeholder={`Scene ${editing + 1}`}
              aria-label="Scene name"
              value={edited.name}
              onChange={(e) => store().updateScene(editing, { name: e.target.value })}
            />
            <div className={styles.colors} role="group" aria-label="Scene colour">
              {[null, ...(Object.keys(SCENE_COLORS) as SceneColor[])].map((color) => (
                <HardwareButton
                  key={color ?? 'none'}
                  size="small"
                  className={styles.scene}
                  style={
                    {
                      '--scene-color': color ? SCENE_COLORS[color] : 'transparent',
                    } as CSSProperties
                  }
                  icon={<span className={styles.swatch} aria-hidden="true" />}
                  label={color ?? 'none'}
                  uppercase={false}
                  active={edited.color === color}
                  onClick={() => store().updateScene(editing, { color })}
                />
              ))}
            </div>
            <HardwareFader
              label="Output level"
              orientation="horizontal"
              length={180}
              min={MIN_DB}
              max={12}
              step={0.1}
              snapTo={0}
              snapThreshold={1}
              value={toDb(edited.level)}
              formatValue={formatDb}
              onChange={(db) => store().updateScene(editing, { level: fromDb(db) })}
            />
            <HardwareButton label="Done" type="submit" />
          </form>
        )}
      </Dialog>
    </div>
  )
}
