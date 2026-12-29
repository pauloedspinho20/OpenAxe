import { Fragment, useMemo, type CSSProperties } from 'react'
import { Spinner } from '@openaxe/ui'
import type { CompileBlueprintResult } from '../../../ai/blueprintToPreset'
import { IN_RAIL, OUT_RAIL } from '../../../engine/gridConfig'
import { useIsMobile, useIsPhone } from '../../../hooks/useViewport'
import { BlockFace } from '../../grid/BlockCard/BlockFace'
import { CABLE_ROOT_ATTR, CableLayer } from '../../grid/CableLayer/CableLayer'
import { jackElementId } from '../../grid/jackId'
import {
  describeRigBlock,
  dryPathId,
  mutedCables,
  mutedPaths,
  rigBlocks,
  rigCables,
} from './rigBlocks'
import styles from './RigPreview.module.css'

export interface RigPreviewProps {
  compiled: CompileBlueprintResult
  /** The scene shown, from 0. */
  scene: number
  selectedId: string | null
  /** The blocks a capture is downloading for. */
  downloading?: ReadonlySet<string> | undefined
  onSelect: (blockId: string) => void
}

/**
 * The generated rig as it will be on the grid, with the grid's own blocks and cables.
 * Like the grid, it runs left to right, and top to bottom on narrow screens.
 */
export function RigPreview({
  compiled,
  scene,
  selectedId,
  downloading,
  onSelect,
}: RigPreviewProps) {
  const vertical = useIsMobile()
  const compact = useIsPhone()
  const { preset, paths } = compiled
  const blocks = useMemo(() => rigBlocks(compiled, scene), [compiled, scene])
  const { edges, bends } = useMemo(() => rigCables(compiled), [compiled])
  const mutedEdges = useMemo(() => mutedCables(compiled, scene, edges), [compiled, scene, edges])
  const muted = mutedPaths(compiled, scene)

  const cols = Math.max(...preset.blocks.map((b) => b.col)) + 1
  const rows = Math.max(paths?.paths.length ?? 1, ...preset.blocks.map((b) => b.row + 1))
  // The rails take the first and last place along the signal. Top to bottom, the path names
  // have a row of their own.
  const namesAt = vertical && paths ? paths.before.length + 1 : Infinity
  const at = (along: number) => along + (along >= namesAt ? 1 : 0)
  const place = (row: number, along: number, length = 1): CSSProperties => {
    const across = { start: row + 1, end: row + 2 }
    const flow = { start: along + 1, end: along + 1 + length }
    const [r, c] = vertical ? [flow, across] : [across, flow]
    return { gridRow: `${r.start} / ${r.end}`, gridColumn: `${c.start} / ${c.end}` }
  }
  const mixerCol = preset.blocks.find((b) => b.id === paths?.mixerId)?.col ?? 0

  return (
    <div className={styles.scroller}>
      <div
        role="group"
        aria-label="Generated rig"
        className={`${styles.board} ${vertical ? styles.vertical : ''} ${compact ? styles.compact : ''}`}
        data-plain={rows === 1 || undefined}
        data-split={paths ? '' : undefined}
        style={
          { '--cols': cols, '--rows': rows, '--before': paths?.before.length ?? 0 } as CSSProperties
        }
        {...{ [CABLE_ROOT_ATTR]: '' }}
      >
        <CableLayer
          edges={edges}
          bends={bends}
          recomputeKey={`${preset.id}|${preset.blocks.map((b) => [b.id, b.row, b.col].join()).join('|')}`}
          dragPreview={null}
          vertical={vertical}
          compact={compact}
          mutedEdges={mutedEdges}
        />
        <span className={styles.rail} style={place(0, 0)}>
          In
          <span
            className={`${styles.railJack} ${styles.railOut}`}
            data-jack-id={jackElementId(IN_RAIL, 'out', 0)}
          />
        </span>
        {paths?.paths.map((path, i) => (
          <Fragment key={i}>
            <span
              className={styles.pathName}
              data-muted={muted[i] || undefined}
              style={
                vertical
                  ? place(i, namesAt)
                  : place(i, paths.before.length + 1, Math.max(1, mixerCol - paths.before.length))
              }
            >
              {i + 1} {path.name}
            </span>
            {path.blocks.length === 0 && (
              <span
                className={styles.dry}
                data-muted={muted[i] || undefined}
                style={place(i, at(paths.before.length + 1))}
              >
                <span data-jack-id={jackElementId(dryPathId(i), 'in', 0)} />
                Dry
                <span data-jack-id={jackElementId(dryPathId(i), 'out', 0)} />
              </span>
            )}
          </Fragment>
        ))}
        {blocks.map((rig) => (
          <div
            key={rig.block.id}
            className={styles.cell}
            data-muted={rig.muted || undefined}
            style={place(rig.block.row, at(rig.block.col + 1))}
          >
            <BlockFace
              preview
              blockId={rig.block.id}
              kind={rig.block.kind}
              label={rig.label}
              channel={rig.channel}
              bypassed={rig.bypassed}
              selected={rig.block.id === selectedId}
              compact={compact}
              role="button"
              tabIndex={0}
              aria-pressed={rig.block.id === selectedId}
              aria-label={describeRigBlock(rig, downloading?.has(rig.block.id))}
              onClick={() => onSelect(rig.block.id)}
              onKeyDown={(e) => {
                if (e.key !== 'Enter' && e.key !== ' ') return
                e.preventDefault()
                onSelect(rig.block.id)
              }}
            />
            {downloading?.has(rig.block.id) ? (
              <span className={styles.downloading}>
                <Spinner size="small" />
              </span>
            ) : (
              rig.needsCapture && (
                <span className={styles.needsCapture} title="Needs a capture" aria-hidden="true">
                  !
                </span>
              )
            )}
          </div>
        ))}
        <span className={styles.rail} style={place(0, at(cols + 1))}>
          Out
          <span
            className={`${styles.railJack} ${styles.railIn}`}
            data-jack-id={jackElementId(OUT_RAIL, 'in', 0)}
          />
        </span>
      </div>
    </div>
  )
}
