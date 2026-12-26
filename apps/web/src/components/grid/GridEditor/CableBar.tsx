import { HardwareButton } from '@openaxe/ui'
import { IN_RAIL, OUT_RAIL, jack, jackKey, type Jack } from '../../../engine/gridConfig'
import { useGraphStore } from '../../../state/graphStore'
import { blockInstanceLabel } from '../blockOptions'
import styles from './GridEditor.module.css'

/** In place of the input rail while cables are edited: what they start from. */
export function CableSourceBar({
  source,
  inPorts,
  onSource,
  onDone,
}: {
  source: Jack
  inPorts: readonly number[]
  onSource: (source: Jack) => void
  onDone: () => void
}) {
  const name = useGraphStore((s) => {
    const block = s.blocks.find((b) => b.id === source.blockId)
    return block ? blockInstanceLabel(block, s.blocks) : 'the input'
  })
  return (
    <div className={styles.cableBar} role="toolbar" aria-label="Edit cables">
      {inPorts.map((port) => (
        <HardwareButton
          key={port}
          size="small"
          label={inPorts.length > 1 ? `In ${port + 1}` : 'In'}
          ariaLabel={`Cables from ${inPorts.length > 1 ? `input ${port + 1}` : 'the input'}`}
          active={source.blockId === IN_RAIL && source.port === port}
          onClick={() => onSource(jack(IN_RAIL, port))}
        />
      ))}
      <span className={styles.cableText} aria-live="polite">
        Tap where {name} goes next
      </span>
      <HardwareButton size="small" label="Done" variant="accent" onClick={onDone} />
    </div>
  )
}

/** In place of the output rail while cables are edited: the outputs, to connect or disconnect. */
export function CableOutputBar({
  source,
  outPorts,
  onToggle,
}: {
  source: Jack
  outPorts: readonly number[]
  onToggle: (to: Jack) => void
}) {
  const edges = useGraphStore((s) => s.edges)
  return (
    <div className={styles.cableBar} role="toolbar" aria-label="Output cables">
      {outPorts.map((port) => (
        <HardwareButton
          key={port}
          fullWidth
          size="small"
          tone="led-on"
          label={outPorts.length > 1 ? `Out ${port + 1}` : 'Output'}
          active={edges.some(
            (e) =>
              jackKey(e.from) === jackKey(source) &&
              e.to.blockId === OUT_RAIL &&
              e.to.port === port,
          )}
          onClick={() => onToggle(jack(OUT_RAIL, port))}
        />
      ))}
    </div>
  )
}
