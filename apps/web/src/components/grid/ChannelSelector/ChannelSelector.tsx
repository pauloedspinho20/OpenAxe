import { useState, type MouseEvent } from 'react'
import { create } from 'zustand'
import { useShallow } from 'zustand/react/shallow'
import {
  ContextMenu,
  DotsHorizontalIcon,
  HardwareButton,
  toast,
  type ContextMenuAnchor,
  type ContextMenuItem,
} from '@openaxe/ui'
import {
  clearChannel,
  pasteChannel,
  readChannel,
  swapChannels,
  type ChannelContent,
} from '../../../presets/channelActions'
import type { PresetRig } from '../../../presets/types'
import { useEngineVersion } from '../../../state/engineVersion'
import { useGraphStore } from '../../../state/graphStore'
import { sceneUi } from '../../../state/sceneUi'
import { AllScenesLabel } from '../../scenes/AllScenesLabel/AllScenesLabel'
import { useCopyToScenes } from '../CopyToScenesDialog/CopyToScenesDialog'
import { channelLetter, channelTexts } from './channelText'
import styles from './ChannelSelector.module.css'

/** The channel last copied. It fits only the block it came from. */
const useCopiedChannel = create<{
  copied: { blockId: string; letter: string; content: ChannelContent } | null
}>(() => ({ copied: null }))

export interface ChannelSelectorProps {
  blockId: string
  rig: PresetRig | null
  context: AudioContext | null
  /**
   * `letters`: the four buttons and the current one's scenes. `column`: the same, one
   * above the other, no taller than what is beside it. `list`: a row for each.
   */
  variant: 'letters' | 'column' | 'list'
}

/**
 * Channels A to D of an amp, model or cab block (issue #731): pick one for the current
 * scene, and see which scenes an edit will change. A block without channels gets the
 * "All scenes" label instead, as its model is the same in every scene.
 */
export function ChannelSelector({ blockId, rig, context, variant }: ChannelSelectorProps) {
  // Names and loading states live on the rig.
  useEngineVersion((s) => s.version)
  const shown = useGraphStore(useShallow((s) => channelTexts(s, blockId)))
  const copied = useCopiedChannel((s) => s.copied)
  const [menu, setMenu] = useState<{ channel: number; anchor: ContextMenuAnchor } | null>(null)

  if (!sceneUi.visible) return null
  if (!shown) return variant !== 'list' ? <AllScenesLabel /> : null

  const [current, ...texts] = shown
  const block = rig?.getBlock(blockId) ?? null
  const isIr = block?.kind === 'cab'
  const target = menu?.channel ?? current
  const letter = channelLetter(target)
  const on = rig && context && { rig, context }

  const assetName = (channel: number): string => {
    const asset = block?.assets?.get(channel)
    if (!asset) return isIr ? 'No IR' : 'No model'
    if (asset.state === 'missing') return `${asset.name} (not on this device)`
    return asset.state === 'waiting' ? `${asset.name} (loading)` : asset.name
  }

  const pick = (channel: number) => {
    if (!texts[channel]) {
      toast.info(`Channel ${channelLetter(channel)} starts as a copy of ${channelLetter(current)}`)
    }
    useGraphStore.getState().selectChannel(blockId, channel)
    useEngineVersion.getState().bump()
  }

  const openMenu = (channel: number) => (e: MouseEvent<HTMLButtonElement>) => {
    e.preventDefault()
    const box = e.currentTarget.getBoundingClientRect()
    const pointer = e.type === 'contextmenu' && (e.clientX || e.clientY)
    setMenu({
      channel,
      anchor: pointer ? { x: e.clientX, y: e.clientY } : { x: box.left, y: box.bottom },
    })
  }

  const run = (action: Promise<void>) =>
    void action.catch((error: unknown) =>
      toast.error('Could not change the channel', {
        description: error instanceof Error ? error.message : String(error),
      }),
    )

  const letterButton = (channel: number) => {
    const used = texts[channel] !== ''
    const name = channelLetter(channel)
    const what = used ? `${assetName(channel)}, ${texts[channel]}` : 'empty'
    return (
      <span key={channel} className={channel === current ? styles.current : styles.slot}>
        <HardwareButton
          size="small"
          label={name}
          ariaLabel={`Channel ${name}, ${what}`}
          title={used ? what : `Empty - starts as a copy of ${channelLetter(current)}`}
          tone="led-on"
          active={channel === current}
          className={used ? styles.letter : `${styles.letter} ${styles.empty}`}
          onClick={() => pick(channel)}
          onContextMenu={openMenu(channel)}
        />
      </span>
    )
  }

  const used = texts[target] !== ''
  const loading = block?.assets?.get(target)?.state === 'waiting'
  const inUse = used && texts[target] !== 'No scenes'
  const canPaste = copied?.blockId === blockId

  return (
    <div
      className={{ list: styles.list, letters: styles.compact, column: styles.column }[variant]}
      role="group"
      aria-label="Channels"
      data-tour={variant === 'list' ? 'channel-list' : 'channel-selector'}
    >
      {variant !== 'list' ? (
        <>
          <div className={styles.letters}>{texts.map((_, i) => letterButton(i))}</div>
          <span
            className={styles.scenes}
            title={`Changing a knob or the ${isIr ? 'IR' : 'model'} changes channel ${channelLetter(current)}, in every scene that uses it`}
          >
            {texts[current]}
          </span>
        </>
      ) : (
        texts.map((text, i) => (
          <div key={i} className={styles.row}>
            {letterButton(i)}
            <span className={styles.what}>
              <span className={text ? styles.name : styles.none}>
                {text ? assetName(i) : 'Empty'}
              </span>
              {text && <span className={styles.scenes}>{text}</span>}
            </span>
            <HardwareButton
              size="small"
              iconOnly
              icon={<DotsHorizontalIcon />}
              label={`Channel ${channelLetter(i)} actions`}
              title="Copy, paste, swap or clear"
              onClick={openMenu(i)}
            />
          </div>
        ))
      )}

      <ContextMenu
        open={menu !== null}
        anchor={menu?.anchor ?? null}
        label={`Channel ${letter} actions`}
        onClose={() => setMenu(null)}
        zIndex={400}
        items={[
          ...(target === current
            ? [
                {
                  id: 'scenes',
                  label: `Use ${letter} in scenes`,
                  onSelect: () => useCopyToScenes.setState({ blockId }),
                },
              ]
            : []),
          {
            id: 'copy',
            label: `Copy ${letter}`,
            disabled: !used || !rig,
            onSelect: () => {
              const content = rig && readChannel(rig, blockId, target)
              if (!content) return
              useCopiedChannel.setState({ copied: { blockId, letter, content } })
              toast.info(`Copied channel ${letter}`)
            },
          },
          {
            id: 'paste',
            label: canPaste ? `Paste ${copied.letter} into ${letter}` : 'Paste',
            disabled: !canPaste || !on,
            title: copied && !canPaste ? 'The copied channel is from another block' : undefined,
            onSelect: () => on && copied && run(pasteChannel(on, blockId, target, copied.content)),
          },
          ...(target === current
            ? []
            : [
                {
                  id: 'swap',
                  label: `Swap with ${channelLetter(current)}`,
                  disabled: !used || !on,
                  title: 'Scenes keep their letter, so they change sound',
                  onSelect: () => on && run(swapChannels(on, blockId, target, current)),
                },
              ]),
          {
            id: 'clear',
            // In words, as a phone shows no tooltip.
            label: `Clear ${letter}${inUse ? ' (in use)' : loading ? ' (loading)' : ''}`,
            danger: true,
            disabled: !used || inUse || loading,
            title: inUse
              ? `Used by ${texts[target]!.replace(/^[AS]/, (c) => c.toLowerCase())}`
              : loading
                ? 'Still loading'
                : undefined,
            onSelect: () => clearChannel(blockId, target),
          },
        ].map(
          ({
            title,
            ...item
          }: { title?: string | undefined } & Omit<ContextMenuItem, 'title'>) => ({
            ...item,
            ...(title !== undefined && { title }),
          }),
        )}
      />
    </div>
  )
}
