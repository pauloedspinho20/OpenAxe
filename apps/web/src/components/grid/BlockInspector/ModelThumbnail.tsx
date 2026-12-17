import { useState } from 'react'
import { BlockIcon } from '@openaxe/ui'
import type { BlockKind } from '../../../engine/blocks/Block'
import styles from './ModelThumbnail.module.css'

export interface ModelThumbnailProps {
  kind: BlockKind
  name: string
  /** Null for a local file, which has no artwork. */
  imageUrl: string | null
  onClick: () => void
}

/** The loaded model's artwork as a button. Shows the block icon when there is no image or it fails to load. */
export function ModelThumbnail({ kind, name, imageUrl, onClick }: ModelThumbnailProps) {
  const [failedUrl, setFailedUrl] = useState<string | null>(null)
  const title = `View details for ${name}`

  return (
    <button
      type="button"
      className={styles.thumbnail}
      onClick={onClick}
      title={title}
      aria-label={title}
    >
      {imageUrl && imageUrl !== failedUrl ? (
        <img
          key={imageUrl}
          src={imageUrl}
          alt=""
          className={styles.image}
          draggable={false}
          onError={() => setFailedUrl(imageUrl)}
        />
      ) : (
        <BlockIcon kind={kind} size={32} />
      )}
    </button>
  )
}
