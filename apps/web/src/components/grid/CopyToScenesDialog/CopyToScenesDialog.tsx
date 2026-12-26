import { useState } from 'react'
import { create } from 'zustand'
import { Dialog, HardwareButton, toast } from '@openaxe/ui'
import { useGraphStore } from '../../../state/graphStore'
import { blockInstanceLabel } from '../blockOptions'
import { channelLetter } from '../ChannelSelector/channelText'
import styles from './CopyToScenesDialog.module.css'

/** Which block's settings are being copied; opened from the block's menus. */
export const useCopyToScenes = create<{ blockId: string | null }>(() => ({ blockId: null }))

/** A block with channels gives other scenes its letter, not its settings (issue #731). */
export const copyToScenesLabel = (block: { channel?: number; channels?: unknown }): string =>
  block.channels
    ? `Use channel ${channelLetter(block.channel ?? 0)} in scenes`
    : 'Copy settings to scenes'

const close = () => useCopyToScenes.setState({ blockId: null })

/** Copies one block's settings from the current scene to chosen ones (issue #712). */
export function CopyToScenesDialog() {
  const blockId = useCopyToScenes((s) => s.blockId)
  // Nothing while closed, so that knob moves don't re-render this.
  const blocks = useGraphStore((s) => (blockId ? s.blocks : null)) ?? []
  const block = blocks.find((b) => b.id === blockId)
  const letter = block?.channels ? channelLetter(block.channel ?? 0) : null
  return (
    <Dialog
      open={block !== undefined}
      onClose={close}
      title={
        !block
          ? ''
          : letter
            ? `Use ${blockInstanceLabel(block, blocks)} channel ${letter}`
            : `Copy ${blockInstanceLabel(block, blocks)} settings`
      }
      // Above the block's details, where it can be opened from.
      zIndex={330}
      mobilePresentation="sheet"
    >
      {block && <CopyForm key={block.id} blockId={block.id} letter={letter} />}
    </Dialog>
  )
}

function CopyForm({ blockId, letter }: { blockId: string; letter: string | null }) {
  const scenes = useGraphStore((s) => s.scenes)
  const active = useGraphStore((s) => s.activeScene)
  const [chosen, setChosen] = useState<readonly number[]>([])
  const [withBypass, setWithBypass] = useState(false)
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
        const where = targets.length === 1 ? '1 scene' : `${targets.length} scenes`
        toast.success(letter ? `${where} now on channel ${letter}` : `Copied to ${where}`)
        close()
      }}
    >
      <div
        className={styles.scenes}
        role="group"
        aria-label={letter ? 'Scenes to change' : 'Scenes to copy to'}
      >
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
      <HardwareButton
        label={letter ? `Use ${letter}` : 'Copy'}
        type="submit"
        disabled={targets.length === 0}
      />
    </form>
  )
}
