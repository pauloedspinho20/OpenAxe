import { useState } from 'react'
import { Dialog, HardwareButton, toast } from '@openaxe/ui'
import { useGraphStore, type BlockInstance } from '../../../state/graphStore'
import { useSelection } from '../../../state/selection'
import { BLOCK_KIND_LABELS, blockInstanceLabel } from '../blockOptions'
import { BLOCK_OPTIONS } from '../blockOptions'
import { BlockChip } from '../BlockPalette/BlockChip'
import { jack } from '../../../engine/gridConfig'
import type { BlockKind } from '../../../engine/blocks/Block'
import { whyNotAdd } from '../../../engine/blocks/onePerRig'
import { copyToScenesLabel, useCopyToScenes } from '../CopyToScenesDialog/CopyToScenesDialog'
import { openCatalogForNewBlock } from '../openCatalogForNewBlock'
import { removeBlockFromPreset } from '../sceneBlockMessages'
import { sceneUi } from '../../../state/sceneUi'
import styles from './BlockActionSheet.module.css'

export interface BlockActionSheetProps {
  open: boolean
  label: string
  blockId: string | null
  onClose: () => void
  /** Phones: put a block right after this one, and edit its cables by tapping. */
  onAddAfter?: (() => void) | undefined
  onEditCables?: (() => void) | undefined
}

export function BlockActionSheet({
  open,
  label,
  blockId,
  onClose,
  onAddAfter,
  onEditCables,
}: BlockActionSheetProps) {
  const blocks = useGraphStore((s) => s.blocks)
  const edges = useGraphStore((s) => s.edges)
  const instance = blockId ? (blocks.find((b) => b.id === blockId) ?? null) : null
  const [lastInstance, setLastInstance] = useState<BlockInstance | null>(null)
  if (instance && instance !== lastInstance) {
    setLastInstance(instance)
  }
  const displayInstance = instance ?? (lastInstance?.id === blockId ? lastInstance : null)

  if (!blockId || !displayInstance) return null

  const incoming = edges.filter((e) => e.to.blockId === blockId)
  const outgoing = edges.filter((e) => e.from.blockId === blockId)
  const hasConnections = incoming.length > 0 || outgoing.length > 0

  const handleRemove = () => {
    removeBlockFromPreset(blockId)
    useSelection.getState().clear()
    onClose()
  }

  const handleBypass = () => {
    useGraphStore.getState().setBlockBypass(blockId, !displayInstance.bypass)
    useSelection.getState().clear()
    onClose()
  }

  const handleDisconnectAll = () => {
    incoming.forEach((e) => useGraphStore.getState().disconnect(e.id))
    outgoing.forEach((e) => useGraphStore.getState().disconnect(e.id))
    useGraphStore.getState().disconnectConnections(jack(blockId, 0), 'in')
    useGraphStore.getState().disconnectConnections(jack(blockId, 0), 'out')
    toast('Disconnected', { description: `${label} — all cables removed` })
  }

  const handleChangeKind = (kind: BlockKind) => {
    if (kind === displayInstance.kind) {
      toast('Already is ' + BLOCK_KIND_LABELS[kind])
      return
    }
    const { row, col } = displayInstance
    // Save cables to try to preserve them on the replacement when ports are compatible.
    const savedIncoming = [...incoming]
    const savedOutgoing = [...outgoing]
    useGraphStore.getState().removeBlock(blockId)
    const newId = useGraphStore.getState().addBlock(kind, row, col)
    // addBlock auto-wires a fresh IN→new→OUT / splice. For a replacement we want to
    // keep the previous routing instead, so drop whatever it just auto-wired.
    const afterEdges = useGraphStore.getState().edges
    for (const e of afterEdges) {
      if (e.from.blockId === newId || e.to.blockId === newId) {
        useGraphStore.getState().disconnect(e.id)
      }
    }
    // Re-attach saved cables where the new kind's ports allow it.
    let preserved = 0
    let dropped = 0
    for (const e of savedIncoming) {
      const res = useGraphStore.getState().connect(e.from, { blockId: newId, port: e.to.port })
      if (res.ok) preserved++
      else dropped++
    }
    for (const e of savedOutgoing) {
      const res = useGraphStore.getState().connect({ blockId: newId, port: e.from.port }, e.to)
      if (res.ok) preserved++
      else dropped++
    }
    if (dropped > 0) {
      toast.warning('Some cables could not be kept', {
        description: `${preserved} kept, ${dropped} dropped — new block has different jacks.`,
      })
    }
    openCatalogForNewBlock(newId, kind)
    useSelection.getState().select(newId)
    onClose()
  }

  const groups = Array.from(new Set(BLOCK_OPTIONS.map((o) => o.group)))

  return (
    <Dialog open={open} onClose={onClose} title={`${label} — actions`} mobilePresentation="sheet">
      <div className={styles.sheet}>
        {(onAddAfter || onEditCables) && displayInstance.kind !== 'send' && (
          <div className={styles.footerActions}>
            {onAddAfter && (
              <HardwareButton
                label="Add after"
                ariaLabel="Add a block after this"
                fullWidth
                onClick={() => {
                  onClose()
                  onAddAfter()
                }}
              />
            )}
            {onEditCables && (
              <HardwareButton
                label="Edit cables"
                fullWidth
                onClick={() => {
                  onClose()
                  onEditCables()
                }}
              />
            )}
          </div>
        )}
        {/* Change block type — same list as Add a block */}
        <div className={styles.section}>
          <p className={styles.sectionTitle}>Change block type</p>
          {/*   <p className={styles.hint}>Replace this slot with a different block. Current: {label}.</p> */}
          {groups.map((group) => (
            <div key={group} className={styles.group}>
              <span className={`label ${styles.groupLabel}`}>{group}</span>
              <div className={styles.options}>
                {BLOCK_OPTIONS.filter((o) => o.group === group).map((option) => {
                  const isCurrent = option.kind === displayInstance.kind
                  const taken = isCurrent
                    ? null
                    : whyNotAdd(
                        option.kind,
                        blocks.map((b) => b.kind),
                      )
                  const disabled = option.disabled || taken !== null
                  return (
                    <BlockChip
                      key={option.kind}
                      kind={option.kind}
                      label={option.label}
                      size={64}
                      role="menuitem"
                      disabled={disabled}
                      aria-label={
                        taken
                          ? `${option.label} - ${taken}`
                          : option.disabled
                            ? `${option.label} - not yet available (${option.vendor})`
                            : isCurrent
                              ? `${option.label} (current)`
                              : option.label
                      }
                      aria-current={isCurrent || undefined}
                      title={
                        taken ??
                        (option.disabled
                          ? option.vendor
                          : isCurrent
                            ? 'Current block type'
                            : undefined)
                      }
                      style={
                        isCurrent
                          ? ({
                              borderColor: 'var(--state-selected-border)',
                              color: 'var(--ink-1)',
                            } as React.CSSProperties)
                          : undefined
                      }
                      onClick={() => {
                        if (!disabled) handleChangeKind(option.kind)
                      }}
                      onKeyDown={(e) => {
                        if (!disabled && (e.key === 'Enter' || e.key === ' ')) {
                          e.preventDefault()
                          handleChangeKind(option.kind)
                        }
                      }}
                    />
                  )
                })}
              </div>
            </div>
          ))}
        </div>

        {/* Cables */}
        <div className={styles.section}>
          <p className={styles.sectionTitle}>Cables</p>
          {incoming.length === 0 && outgoing.length === 0 ? (
            <p className={styles.empty}>
              {onEditCables
                ? 'No cables yet.'
                : 'No cables. On mobile: tap an output jack then an input, then Confirm — or drag on desktop.'}
            </p>
          ) : (
            <div
              className={`${styles.connectionList} ${incoming.length + outgoing.length === 2 ? styles.connectionListPair : ''}`}
            >
              {incoming.map((e) => {
                const src = blocks.find((b) => b.id === e.from.blockId)
                const srcLabel =
                  e.from.blockId === 'IN'
                    ? 'IN'
                    : src
                      ? blockInstanceLabel(src, blocks)
                      : e.from.blockId.slice(0, 4)
                return (
                  <div key={e.id} className={styles.connectionRow}>
                    <span>
                      ← {srcLabel} (in {e.to.port + 1})
                    </span>
                    <HardwareButton
                      label="Disconnect"
                      onClick={() => useGraphStore.getState().disconnect(e.id)}
                    />
                  </div>
                )
              })}
              {outgoing.map((e) => {
                const dst = blocks.find((b) => b.id === e.to.blockId)
                const dstLabel =
                  e.to.blockId === 'OUT'
                    ? 'OUT'
                    : dst
                      ? blockInstanceLabel(dst, blocks)
                      : e.to.blockId.slice(0, 4)
                return (
                  <div key={e.id} className={styles.connectionRow}>
                    <span>
                      → {dstLabel} (out {e.from.port + 1})
                    </span>
                    <HardwareButton
                      label="Disconnect"
                      onClick={() => useGraphStore.getState().disconnect(e.id)}
                    />
                  </div>
                )
              })}
            </div>
          )}
          <div className={styles.footerActions}>
            {hasConnections && (
              <HardwareButton label="Disconnect cables" onClick={handleDisconnectAll} fullWidth />
            )}
            <HardwareButton
              label={displayInstance.bypass ? 'ENABLE BLOCK' : 'BYPASS BLOCK'}
              onClick={handleBypass}
              fullWidth
            />
            {sceneUi.visible && (
              <HardwareButton
                label={copyToScenesLabel(displayInstance).toUpperCase()}
                onClick={() => {
                  onClose()
                  useCopyToScenes.setState({ blockId })
                }}
                fullWidth
              />
            )}
            <HardwareButton
              label="REMOVE BLOCK"
              onClick={handleRemove}
              fullWidth
              variant="danger"
            />
          </div>
        </div>
      </div>
    </Dialog>
  )
}
