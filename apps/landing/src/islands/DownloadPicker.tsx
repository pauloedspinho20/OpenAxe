/**
 * Pick a system and an artifact, get the files. Android has one app and no
 * plugin, so it skips the artifact choice. Server-rendered for macOS so the
 * links work without JS; on load it switches to the visitor's OS, or the one in
 * `?os=` (the hero's "Download for " button sets it).
 */
import { ButtonGroup, HardwareButton } from '@openaxe/ui'
import { useState, useSyncExternalStore } from 'react'
import {
  TARGET_LABEL,
  TARGET_ORDER,
  detectTarget,
  type Artifact,
  type Download,
  type DownloadMatrix,
  type DownloadTarget,
} from '../lib/releases'
import { BrandIcon } from '../components/brand/BrandIcon'
import type { BrandId } from '../data/brands'
import styles from './DownloadPicker.module.css'

const TARGET_BRAND: Readonly<Record<DownloadTarget, BrandId>> = {
  mac: 'apple',
  win: 'windows',
  linux: 'linux',
  android: 'android',
}

export interface DownloadPickerProps {
  version: string
  date: string
  matrix: DownloadMatrix
  /** The Android app; null when this release has none. */
  apk: Download | null
  checksumsUrl: string
  releaseUrl: string
  /** Where to look for builds this release doesn't have. */
  allReleasesHref: string
}

const ARTIFACT_LABEL: Readonly<Record<Artifact, string>> = {
  desktop: 'Desktop app',
  plugin: 'Plugin',
}

function isTarget(value: string | undefined): value is DownloadTarget {
  return TARGET_ORDER.some((target) => target === value)
}

/** Nothing here changes while the page is open. */
const subscribe = () => () => {}

/**
 * `?os=`, the visitor's OS and `?artifact=`, as one string (a stable
 * snapshot). The server has none of them; React swaps in the browser's values
 * right after hydration.
 */
function browserChoice(): string {
  const params = new URLSearchParams(window.location.search)
  return [
    params.get('os') ?? '',
    detectTarget(navigator.userAgent) ?? '',
    params.get('artifact') ?? '',
  ].join('|')
}

export default function DownloadPicker({
  version,
  date,
  matrix,
  apk,
  checksumsUrl,
  releaseUrl,
  allReleasesHref,
}: DownloadPickerProps) {
  const [queryOs, agentOs, queryArtifact] = useSyncExternalStore(
    subscribe,
    browserChoice,
    () => '||',
  ).split('|')
  const detected = isTarget(agentOs) ? agentOs : null
  // The visitor's pick wins; until then, the query, then their OS.
  const [chosenOs, setOs] = useState<DownloadTarget | null>(null)
  const os: DownloadTarget = chosenOs ?? (isTarget(queryOs) ? queryOs : (detected ?? 'mac'))
  const [chosenArtifact, setArtifact] = useState<Artifact | null>(null)
  const artifact: Artifact = chosenArtifact ?? (queryArtifact === 'plugin' ? 'plugin' : 'desktop')

  const files = os === 'android' ? (apk ? [apk] : []) : matrix[os][artifact]
  const wanted = os === 'android' ? 'app' : ARTIFACT_LABEL[artifact].toLowerCase()

  return (
    <div className={styles.picker}>
      <div className={styles.controls}>
        <ButtonGroup<DownloadTarget>
          label="Operating system"
          className={styles.systems}
          mode="radiogroup"
          value={os}
          onChange={setOs}
          items={TARGET_ORDER.map((value) => ({
            value,
            label: TARGET_LABEL[value],
            icon: <BrandIcon id={TARGET_BRAND[value]} size={16} />,
            badge: value === detected ? 'yours' : undefined,
          }))}
        />
        {os !== 'android' && (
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
        )}
      </div>

      <div className={styles.files} aria-live="polite">
        {files.length > 0 ? (
          <ul className={styles.list}>
            {files.map((file, i) => (
              <li key={file.name} className={styles.file}>
                <span className={styles.meta}>
                  <span className={styles.what}>
                    <BrandIcon id={TARGET_BRAND[os]} size={16} /> {TARGET_LABEL[os]} ·{' '}
                    {file.description}
                  </span>
                  <span className={styles.detail}>
                    {file.name} · {file.size}
                  </span>
                  {file.mirror && (
                    <span className={styles.detail}>
                      Not downloading?{' '}
                      <a href={file.mirror} download>
                        Get it from GitHub
                      </a>
                    </span>
                  )}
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
            There's no {wanted} for {TARGET_LABEL[os]} in v{version}. Check{' '}
            <a href={allReleasesHref}>older releases</a>, or use the web app in the meantime.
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
