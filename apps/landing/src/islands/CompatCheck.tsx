/**
 * "Will it run here?": checks the visitor's browser for what the web app
 * needs (lib/compat.ts) and shows one light per requirement. The server
 * renders the list of requirements with unlit lights, so the page says what
 * the app needs even without JavaScript; the check runs after hydration.
 */
import { Led } from '@openaxe/ui'
import { useEffect, useState, useSyncExternalStore } from 'react'

import {
  COMPAT_REQUIREMENTS,
  detectCompat,
  type CompatEnv,
  type CompatResult,
  type CompatStatus,
} from '../lib/compat'
import styles from './CompatCheck.module.css'

const LED: Record<CompatStatus, { on: boolean; color: 'statusGreen' | 'statusAmber' }> = {
  yes: { on: true, color: 'statusGreen' },
  partial: { on: true, color: 'statusAmber' },
  no: { on: false, color: 'statusGreen' },
}

const SPOKEN: Record<CompatStatus, string> = {
  yes: 'available',
  partial: 'works another way',
  no: 'missing',
}

const VERDICT_LED: Record<CompatResult['verdict'], CompatStatus> = {
  all: 'yes',
  partial: 'partial',
  none: 'no',
}

/** Whether a WebGL 2 context can be made: VISUALS' fallback when there's no WebGPU. */
function probeWebGl2(): boolean {
  try {
    const gl = document.createElement('canvas').getContext('webgl2')
    gl?.getExtension('WEBGL_lose_context')?.loseContext()
    return !!gl
  } catch {
    return false
  }
}

async function probeGpuAdapter(): Promise<boolean | undefined> {
  const gpu = (navigator as { gpu?: { requestAdapter(): Promise<unknown> } }).gpu
  if (!gpu) return undefined
  try {
    return (await gpu.requestAdapter()) !== null
  } catch {
    return false
  }
}

/** Nothing the sync check reads changes while the page is open. */
const subscribe = () => () => {}

let syncResult: CompatResult | null = null

/** The check without the GPU adapter (that one is async), computed once per page. */
function browserSnapshot(): CompatResult {
  syncResult ??= detectCompat(window as unknown as CompatEnv, { webgl2: probeWebGl2() })
  return syncResult
}

export default function CompatCheck() {
  // null on the server and during hydration, so the server HTML matches.
  const initial = useSyncExternalStore(subscribe, browserSnapshot, () => null)
  const [withGpu, setWithGpu] = useState<CompatResult | null>(null)

  useEffect(() => {
    let live = true
    void probeGpuAdapter().then((gpuAdapter) => {
      if (!live || gpuAdapter === undefined) return
      setWithGpu(
        detectCompat(window as unknown as CompatEnv, { webgl2: probeWebGl2(), gpuAdapter }),
      )
    })
    return () => {
      live = false
    }
  }, [])

  const result = withGpu ?? initial

  const verdictStatus = result ? VERDICT_LED[result.verdict] : null

  return (
    <div className={styles.check} data-verdict={result?.verdict ?? 'pending'}>
      <p className={styles.verdict} role="status" aria-live="polite">
        <Led
          on={verdictStatus ? LED[verdictStatus].on : false}
          color={verdictStatus ? LED[verdictStatus].color : 'statusGreen'}
        />
        <span>
          {result
            ? result.headline
            : 'Checking this browser… (the check needs JavaScript). The web app needs:'}
        </span>
      </p>

      <ul className={styles.list} aria-label="What the web app needs">
        {COMPAT_REQUIREMENTS.map((req) => {
          const item = result?.items.find((i) => i.id === req.id)
          const led = item ? LED[item.status] : { on: false, color: 'statusGreen' as const }
          return (
            <li key={req.id} className={styles.row} data-status={item?.status ?? 'pending'}>
              <Led on={led.on} color={led.color} />
              <span className={styles.label}>
                {req.label}
                <span className={styles.need}>{req.required ? 'Required' : 'Optional'}</span>
                {item && <span className="visually-hidden"> ({SPOKEN[item.status]})</span>}
              </span>
              <span className={styles.detail}>{item ? item.detail : req.need}</span>
            </li>
          )
        })}
      </ul>

      {result && !result.secure && (
        <p className={styles.note}>
          This page isn’t on a secure (HTTPS) connection, so the browser hides some features from
          it. The app itself is served over HTTPS, where they show up.
        </p>
      )}
    </div>
  )
}
