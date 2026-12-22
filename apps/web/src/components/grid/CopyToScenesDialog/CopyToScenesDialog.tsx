import { useState } from 'react'
import { create } from 'zustand'
import { Dialog, HardwareButton, toast } from '@openaxe/ui'
import { useGraphStore } from '../../../state/graphStore'
import { blockInstanceLabel } from '../blockOptions'
import styles from './CopyToScenesDialog.module.css'

/** Which block's settings are being copied; opened from the block's menus. */
export const useCopyToScenes = create<{ blockId: string | null }>(() => ({ blockId: null }))

const close = () => useCopyToScenes.setState({ blockId: null })

/** Copies one block's settings from the current scene to chosen ones (issue #712). */
export function CopyToScenesDialog() {
  const blockId = useCopyToScenes((s) => s.blockId)
  const blocks = useGraphStore((s) => s.blocks)
  const block = blocks.find((b) => b.id === blockId)
  return (
    <Dialog
      open={block !== undefined}
      onClose={close}
      title={block ? `Copy ${blockInstanceLabel(block, blocks)} settings` : ''}
      mobilePresentation="sheet"
    >
      {block && <CopyForm key={block.id} blockId={block.id} />}
    </Dialog>
  )
}

function CopyForm({ blockId }: { blockId: string }) {
  const scenes = useGraphStore((s) => s.scenes)
  const active = useGraphStore((s) => s.activeScene)
  const [chosen, setChosen] = useState<readonly number[]>([])
  const [withBypass, setWithBypass] = useState(false)
  if (!scenes) return null
  const others = scenes.flatMap((scene, i) =>
    i === active ? [] : [{ i, name: scene.name || `Scene ${i + 1}` }],
  )
  const targets = chosen.filter((i) => i !== active)
  const all = targets.length === others.length

  return (
    <form
      className={styles.form}
      onSubmit={(e) => {
        e.preventDefault()
        useGraphStore.getState().copyBlockToScenes(blockId, targets, withBypass)
        toast.success(`Copied to ${targets.length === 1 ? '1 scene' : `${targets.length} scenes`}`)
        close()
      }}
    >
      <div className={styles.scenes} role="group" aria-label="Scenes to copy to">
        {others.map(({ i, name }) => (
          <HardwareButton
            key={i}
            size="small"
            label={name}
            uppercase={false}
            active={targets.includes(i)}
            onClick={() =>
              setChosen(targets.includes(i) ? targets.filter((t) => t !== i) : [...targets, i])
            }
          />
        ))}
        <HardwareButton
          size="small"
          label="All"
          active={all}
          onClick={() => setChosen(all ? [] : others.map(({ i }) => i))}
        />
      </div>
      <HardwareButton
        size="small"
        label="Include bypass"
        title="Also copy whether the block is on or bypassed"
        active={withBypass}
        onClick={() => setWithBypass(!withBypass)}
      />
      <HardwareButton label="Copy" type="submit" disabled={targets.length === 0} />
    </form>
  )
}
