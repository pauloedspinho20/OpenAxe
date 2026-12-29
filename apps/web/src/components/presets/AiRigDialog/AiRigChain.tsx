import type { CompiledPaths } from '../../../ai/blueprintToPreset'
import type { PresetBlockData, PresetScene } from '../../../presets/types'
import styles from './AiRigDialog.module.css'

function ChainBlock({ block, scene }: { block: PresetBlockData; scene: PresetScene | undefined }) {
  const bypassed = scene?.blocks[block.id]?.bypass === true
  const subLabel =
    block.kind === 'cab'
      ? (block.irName ?? 'Pick IR')
      : (block.modelName ?? (block.channels ? 'Pick capture' : undefined))
  return (
    <div className={styles.blockCard} data-bypassed={bypassed}>
      <span className={styles.blockKind}>
        {block.kind} {bypassed ? '· OFF' : '· ON'}
      </span>
      <span className={styles.blockName}>{block.id}</span>
      {subLabel && (
        <span className={styles.blockSub} title={subLabel}>
          {subLabel}
        </span>
      )}
    </div>
  )
}

export interface AiRigChainProps {
  blocks: readonly PresetBlockData[]
  /** Where the rig splits, or left out for a plain chain. */
  paths?: CompiledPaths | undefined
  scene: PresetScene | undefined
}

/** The generated rig from IN to OUT, with parallel paths one above the other. */
export function AiRigChain({ blocks, paths, scene }: AiRigChainProps) {
  const row = (ids: readonly string[]) =>
    ids.map((id) => {
      const block = blocks.find((b) => b.id === id)
      return (
        block && (
          <div key={id} className={styles.chainStep}>
            <span className={styles.arrow}>→</span>
            <ChainBlock block={block} scene={scene} />
          </div>
        )
      )
    })

  const mixer = paths && scene?.blocks[paths.mixerId]?.params
  return (
    <div className={styles.chain} role="group" aria-label="Generated signal chain">
      <span className={styles.railNode}>IN</span>
      {row(paths ? paths.before : blocks.map((b) => b.id))}
      {paths && (
        <>
          <ol className={styles.paths} aria-label="Parallel paths">
            {paths.paths.map((path, i) => {
              const muted = Number(mixer?.[`in${i}_mute`] ?? 0) >= 0.5
              return (
                <li key={i} className={styles.path} data-muted={muted}>
                  <span className={styles.pathName}>
                    {i + 1}. {path.name}
                    {muted && ' · MUTED'}
                  </span>
                  <div className={styles.chain}>
                    {path.blocks.length > 0 ? (
                      row(path.blocks)
                    ) : (
                      <span className={styles.blockSub}>Dry signal</span>
                    )}
                  </div>
                </li>
              )
            })}
          </ol>
          {row([paths.mixerId, ...paths.after])}
        </>
      )}
      <span className={styles.arrow}>→</span>
      <span className={styles.railNode}>OUT</span>
    </div>
  )
}
