import type { ReactNode } from 'react'
import { Led } from '../../primitives/Led/Led'
import { Screws } from '../Screws/Screws'
import styles from './ScreenshotFrame.module.css'

interface BaseProps {
  /** Shown in the frame's top strip, e.g. "RIG". */
  label?: string | undefined
  /** Visible caption under the frame. */
  caption?: ReactNode
  className?: string | undefined
}

interface ImageProps extends BaseProps {
  src: string
  alt: string
  width: number
  height: number
  srcSet?: string | undefined
  sizes?: string | undefined
  /** `eager` + `fetchPriority="high"` for the largest image above the fold. */
  loading?: 'eager' | 'lazy'
  fetchPriority?: 'high' | 'low' | 'auto'
  children?: undefined
}

interface ChildProps extends BaseProps {
  /**
   * Your own image element instead of `src`, e.g. Astro's `<Image />` or a
   * `<picture>`, so the frame works with any image pipeline.
   */
  children: ReactNode
  src?: undefined
}

export type ScreenshotFrameProps = ImageProps | ChildProps

/** A rack bezel around an app screenshot: screws, a status strip and an optional caption. */
export function ScreenshotFrame(props: ScreenshotFrameProps) {
  const { label, caption, className } = props
  return (
    <figure className={`${styles.frame} ${className ?? ''}`}>
      <div className={styles.bezel}>
        <Screws />
        <div className={styles.strip} aria-hidden="true">
          <Led on color="statusGreen" />
          {label && <span className={styles.label}>{label}</span>}
        </div>
        <div className={styles.screen}>
          {props.src !== undefined ? (
            <img
              src={props.src}
              alt={props.alt}
              width={props.width}
              height={props.height}
              srcSet={props.srcSet}
              sizes={props.sizes}
              loading={props.loading ?? 'lazy'}
              fetchPriority={props.fetchPriority}
              decoding="async"
            />
          ) : (
            props.children
          )}
        </div>
      </div>
      {caption && <figcaption className={styles.caption}>{caption}</figcaption>}
    </figure>
  )
}
