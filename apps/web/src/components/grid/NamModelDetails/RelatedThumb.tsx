import { useState } from 'react'
import { BlockIcon } from '@openaxe/ui'
import { NAM_MODEL_KINDS } from '../../../engine/blocks/blockRegistry'
import type { Gear } from '../../../tone3000/types'
import styles from './NamModelDetails.module.css'

/** A related tone's artwork, or its gear icon when there is no image or it fails to load. */
export function RelatedThumb({ gear, imageUrl }: { gear: Gear; imageUrl: string | null }) {
  const [failedUrl, setFailedUrl] = useState<string | null>(null)

  if (imageUrl && imageUrl !== failedUrl) {
    return (
      <img
        src={imageUrl}
        alt=""
        className={styles.relatedThumb}
        loading="lazy"
        onError={() => setFailedUrl(imageUrl)}
      />
    )
  }
  return (
    <span className={styles.relatedThumb} aria-hidden="true">
      {/* TONE3000 can return gear the app has no icon for. */}
      <BlockIcon kind={NAM_MODEL_KINDS.has(gear) ? gear : 'amp'} size={22} />
    </span>
  )
}
