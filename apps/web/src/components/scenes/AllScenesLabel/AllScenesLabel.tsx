import { presetScenesEnabled } from '../../../config/presetScenes'
import styles from './AllScenesLabel.module.css'

/** Marks a control whose setting the eight scenes share (issue #712), next to the ones each scene keeps. */
export function AllScenesLabel({ stacked = false }: { stacked?: boolean }) {
  if (!presetScenesEnabled()) return null
  return (
    <span
      className={stacked ? `${styles.label} ${styles.stacked}` : styles.label}
      title="Changing this changes it in all 8 scenes of the preset"
    >
      All scenes
    </span>
  )
}
