import { FACTORY_PACK } from '../../../factory/factoryPack'
import type { FactoryPack } from '../../../factory/factoryPack'
import { starterRigContents } from '../../../factory/factoryRigs'
import type { Gear } from '../../../tone3000/types'
import styles from './FactorySetupDialog.module.css'

const GEAR_LABELS: Record<Gear, string> = {
  amp: 'Amp',
  'amp-cab': 'Amp + Cab',
  pedal: 'Pedal',
  outboard: 'Outboard',
  space: 'Space',
  cab: 'Cab IR',
}

interface Props {
  pack?: FactoryPack
}

/**
 * Pre-download disclosure for the starter rig (issue #536): what the pack
 * contains, who made every model, under which license, and where it comes
 * from. TONE3000's terms require creator/license info to stay visible and
 * downloads to be an informed, user-requested action; the copy also avoids
 * implying TONE3000 endorses the selection ("chosen by OpenAxe").
 */
export function FactoryPackDisclosure({ pack = FACTORY_PACK }: Props) {
  return (
    <div className={styles.disclosure}>
      <p className={styles.copy}>
        The starter rig is {starterRigContents(pack)}, built from {pack.models.length} community
        captures chosen by OpenAxe as popular starting points. They are made by TONE3000 members and
        hosted by{' '}
        <a href="https://www.tone3000.com" target="_blank" rel="noreferrer">
          TONE3000
        </a>
        . Nothing is downloaded until you press the button below, and then only through your own
        TONE3000 account, into this browser. TONE3000 has not endorsed this selection.
      </p>
      <p className={styles.hint}>
        Each capture stays under its creator&rsquo;s license (shown below) and keeps its attribution
        in your library.
      </p>
      <ul className={styles.modelList} aria-label={`${pack.models.length} models to download`}>
        {pack.models.map((m) => (
          <li key={m.toneId} className={styles.modelItem}>
            <span className={styles.modelName}>{m.name}</span>
            <span className={`label ${styles.modelMeta}`}>
              by{' '}
              <a href={`https://www.tone3000.com/${m.creator}`} target="_blank" rel="noreferrer">
                {m.creator}
              </a>{' '}
              · {GEAR_LABELS[m.gear]} · {m.license.toUpperCase()}
            </span>
          </li>
        ))}
      </ul>
    </div>
  )
}
