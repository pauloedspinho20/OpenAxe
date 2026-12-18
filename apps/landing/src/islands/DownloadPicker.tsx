/**
 * Pick an OS and an artifact, get the files. Server-rendered for macOS so the
 * links work without JS; on load it switches to the visitor's OS, or the one in
 * `?os=` (the hero's "Download for …" button sets it).
 */
import { ButtonGroup, HardwareButton } from '@openaxe/ui'
import { useEffect, useState } from 'react'
import {
  OS_LABEL,
  OS_ORDER,
  detectOs,
  type Artifact,
  type DownloadMatrix,
  type Os,
} from '../lib/releases'
import styles from './DownloadPicker.module.css'

export interface DownloadPickerProps {
  version: string
  date: string
  matrix: DownloadMatrix
  checksumsUrl: string
  releaseUrl: string
  /** Where to look for builds this release doesn't have. */
  allReleasesHref: string
}

const ARTIFACT_LABEL: Readonly<Record<Artifact, string>> = {
  desktop: 'Desktop app',
  plugin: 'Plugin',
}

function isOs(value: string | null): value is Os {
  return value === 'mac' || value === 'win' || value === 'linux'
}

export default function DownloadPicker({
  version,
  date,
  matrix,
  checksumsUrl,
  releaseUrl,
  allReleasesHref,
}: DownloadPickerProps) {
  const [os, setOs] = useState<Os>('mac')
  const [artifact, setArtifact] = useState<Artifact>('desktop')
  const [detected, setDetected] = useState<Os | null>(null)

  useEffect(() => {
    const params = new URLSearchParams(window.location.search)
    const fromQuery = params.get('os')
    const fromAgent = detectOs(navigator.userAgent)
    setDetected(fromAgent)
    if (isOs(fromQuery)) setOs(fromQuery)
    else if (fromAgent) setOs(fromAgent)
    if (params.get('artifact') === 'plugin') setArtifact('plugin')
  }, [])

  const files = matrix[os][artifact]

  return (
    <div className={styles.picker}>
      <div className={styles.controls}>
        <ButtonGroup<Os>
          label="Operating system"
          mode="radiogroup"
          value={os}
          onChange={setOs}
          items={OS_ORDER.map((value) => ({
            value,
            label: OS_LABEL[value],
            badge: value === detected ? 'yours' : undefined,
          }))}
        />
        <ButtonGroup<Artifact>
          label="What to download"
          mode="radiogroup"
          value={artifact}
          onChange={setArtifact}
          items={(['desktop', 'plugin'] as const).map((value) => ({
            value,
            label: ARTIFACT_LABEL[value],
          }))}
        />
      </div>

      <div className={styles.files} aria-live="polite">
        {files.length > 0 ? (
          <ul className={styles.list}>
            {files.map((file, i) => (
              <li key={file.name} className={styles.file}>
                <span className={styles.meta}>
                  <span className={styles.what}>
                    {OS_LABEL[os]} · {file.description}
                  </span>
                  <span className={styles.detail}>
                    {file.name} · {file.size}
                  </span>
                </span>
                <HardwareButton
                  label={`Download ${file.format}`}
                  href={file.url}
                  download
                  variant={i === 0 ? 'accent' : 'default'}
                />
              </li>
            ))}
          </ul>
        ) : (
          <p className={styles.empty}>
            There's no {ARTIFACT_LABEL[artifact].toLowerCase()} for {OS_LABEL[os]} in v{version}.
            Check <a href={allReleasesHref}>older releases</a>, or use the web app in the meantime.
          </p>
        )}
      </div>

      <p className={styles.footer}>
        v{version} · {date} · <a href={checksumsUrl}>SHA-256 checksums</a> ·{' '}
        <a href={releaseUrl}>Release notes</a>
      </p>
    </div>
  )
}
