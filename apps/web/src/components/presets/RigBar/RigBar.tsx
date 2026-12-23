import type { GraphRig } from '../../../engine/GraphRig'
import { PresetSceneBar } from '../../scenes/PresetSceneBar/PresetSceneBar'
import { PresetBar } from '../PresetBar/PresetBar'
import styles from './RigBar.module.css'

/** One row: the current preset on the left, its eight scenes on the right. */
export function RigBar({ rig }: { rig: GraphRig | null }) {
  return (
    <div className={styles.bar} data-tour="scene-bar">
      <PresetBar rig={rig} />
      <PresetSceneBar />
    </div>
  )
}
