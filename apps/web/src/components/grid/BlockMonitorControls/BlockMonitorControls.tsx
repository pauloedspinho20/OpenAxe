import { HardwareButton, PowerIcon } from '@openaxe/ui'
import type { GraphRig } from '../../../engine/GraphRig'
import type { Block } from '../../../engine/blocks/Block'
import { useGraphStore } from '../../../state/graphStore'
import { DynamicsMeter } from '../../global/DynamicsMeter/DynamicsMeter'
import { LiveMeter } from '../../global/LiveMeter/LiveMeter'
import styles from './BlockMonitorControls.module.css'

interface MaybeBypassable {
  setBypass?: (bypass: boolean) => void
}

export interface BlockMonitorControlsProps {
  active: boolean
  blockId: string | null | undefined
  block: Block | null | undefined
  rig: GraphRig | null | undefined
  label: string
}

/**
 * Shared bypass toggle and live block meters (DynamicsMeter for compressor /
 * noise-gate, plus medium IN and OUT level meters) rendered inside block details
 * dialogs to match the main BlockInspector controls.
 */
export function BlockMonitorControls({
  active,
  blockId,
  block,
  rig,
  label,
}: BlockMonitorControlsProps) {
  const bypassed = useGraphStore((s) =>
    blockId ? (s.blocks.find((b) => b.id === blockId)?.bypass ?? false) : false,
  )

  const showBypass =
    active &&
    Boolean(
      block &&
      blockId &&
      block.kind !== 'mixer' &&
      !block.kind.startsWith('send-') &&
      !block.kind.startsWith('return-'),
    )
  const analyser = active && blockId ? (rig?.getBlockAnalyser(blockId) ?? null) : null
  const inputAnalyser = active && blockId ? (rig?.getBlockInputAnalyser?.(blockId) ?? null) : null
  const showDynamicsMeter =
    active &&
    block != null &&
    rig != null &&
    blockId != null &&
    (block.kind === 'compressor' || block.kind === 'noise-gate')
  const showLevelMeters =
    active && block != null && blockId != null && Boolean(analyser || inputAnalyser)
  const showMeters = showDynamicsMeter || showLevelMeters

  if (!showBypass && !showMeters) return null

  return (
    <div className={styles.wrap}>
      {showBypass && (
        <HardwareButton
          size="small"
          icon={<PowerIcon size={14} />}
          active={!bypassed}
          tone="on"
          iconOnly
          onClick={() => {
            if (!blockId) return
            useGraphStore.getState().setBlockBypass(blockId, !bypassed)
            ;(block as MaybeBypassable | null)?.setBypass?.(!bypassed)
          }}
          label={bypassed ? 'Bypassed - click to enable' : 'Click to bypass'}
          ariaLabel={bypassed ? `Enable ${label}` : `Bypass ${label}`}
        />
      )}
      {showMeters && (
        <div className={styles.meters}>
          {showDynamicsMeter && <DynamicsMeter rig={rig!} blockId={blockId!} kind={block!.kind} />}
          {showLevelMeters && (
            <>
              <LiveMeter variant="medium" label="IN" analyser={inputAnalyser} />
              <LiveMeter variant="medium" label="OUT" analyser={analyser} />
            </>
          )}
        </div>
      )}
    </div>
  )
}
