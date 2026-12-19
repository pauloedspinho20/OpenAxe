/**
 * The playable rig: the web app's own RIG view (apps/web/src/embed/RigEmbed)
 * behind a gate where the visitor picks how to feed it, Play (their guitar,
 * through an interface or mic) or DI (a recorded guitar loop). The grid is
 * live underneath the gate from the start, so the gate's click powers the
 * engine on inside the user gesture, as browsers require.
 *
 * The app's code is fetched only when the section comes near the viewport
 * (this island is `client:visible`, and RigEmbed is a further dynamic
 * import), so it costs the rest of the page nothing.
 */
import { HardwareButton, InputIcon, Led, PlayIcon, PowerIcon } from '@openaxe/ui'
import { lazy, Suspense, useRef, useState, type ComponentType } from 'react'

import type { RigEmbedHandle, RigEmbedMode, RigEmbedProps } from '@/embed/RigEmbed'
import styles from './RigPlayground.module.css'

type EngineStatus = 'off' | 'starting' | 'ready' | 'error'

const RigEmbed = lazy(() =>
  import('@/embed/RigEmbed').then((m) => ({
    default: m.RigEmbed as ComponentType<RigEmbedProps>,
  })),
)

export interface RigPlaygroundProps {
  /** The full app, for the "open the app" link. */
  appUrl: string
}

const CHOICES: readonly {
  mode: RigEmbedMode
  title: string
  text: string
  Icon: typeof PlayIcon
}[] = [
  {
    mode: 'live',
    title: 'Play',
    text: 'Plug your guitar into your audio interface. Your browser asks to use it. Use headphones to avoid feedback.',
    Icon: InputIcon,
  },
  {
    mode: 'di',
    title: 'DI',
    text: 'Hear a recorded guitar loop through the rig. No interface needed.',
    Icon: PlayIcon,
  },
]

export default function RigPlayground({ appUrl }: RigPlaygroundProps) {
  const rig = useRef<RigEmbedHandle>(null)
  const [loaded, setLoaded] = useState(false)
  const [status, setStatus] = useState<EngineStatus>('off')
  const [error, setError] = useState<string | null>(null)
  const [mode, setMode] = useState<RigEmbedMode | null>(null)

  const gateOpen = status === 'off' || status === 'error'

  const start = (next: RigEmbedMode) => {
    setMode(next)
    rig.current?.start(next)
  }

  return (
    <div className={styles.root} data-status={status}>
      <div className={styles.toolbar} aria-live="polite">
        <span className={styles.state}>
          <Led on={status === 'ready'} color={status === 'ready' ? 'statusGreen' : 'accent'} />
          {status === 'ready'
            ? mode === 'di'
              ? 'Live · DI loop'
              : 'Live · your input'
            : status === 'starting'
              ? 'Starting the engine…'
              : 'Powered off'}
        </span>
        <span className={styles.tools}>
          <HardwareButton
            size="small"
            label="Reset rig"
            onClick={() => rig.current?.reset()}
            disabled={!loaded}
          />
          {!gateOpen && (
            <HardwareButton
              size="small"
              label="Power off"
              icon={<PowerIcon size={14} />}
              onClick={() => rig.current?.stop()}
            />
          )}
          <HardwareButton size="small" label="Full app" href={appUrl} target="_blank" />
        </span>
      </div>

      <div className={styles.stage}>
        <div
          className={styles.rig}
          inert={gateOpen || undefined}
          aria-hidden={gateOpen || undefined}
        >
          <Suspense fallback={<div className={styles.placeholder} aria-hidden="true" />}>
            <RigEmbed
              ref={(handle: RigEmbedHandle | null) => {
                rig.current = handle
                if (handle) setLoaded(true)
              }}
              onStatusChange={(s, e) => {
                setStatus(s)
                setError(e)
              }}
            />
          </Suspense>
        </div>

        {gateOpen && (
          <div className={styles.gate} role="group" aria-labelledby="rig-gate-title">
            <div className={styles.gatePanel}>
              <p id="rig-gate-title" className={styles.gateTitle}>
                How do you want to play?
              </p>
              <div className={styles.choices}>
                {CHOICES.map(({ mode: m, title, text, Icon }) => (
                  <div key={m} className={styles.choice}>
                    <HardwareButton
                      label={title}
                      icon={<Icon size={18} />}
                      variant={m === 'live' ? 'accent' : 'default'}
                      size="large"
                      fullWidth
                      onClick={() => start(m)}
                      disabled={!loaded}
                      ariaLabel={m === 'live' ? 'Play with your guitar' : 'Play the DI loop'}
                    />
                    <p className={styles.choiceText}>{text}</p>
                  </div>
                ))}
              </div>
              <p className={styles.gateFine}>
                {!loaded
                  ? 'Loading the rig…'
                  : status === 'error'
                    ? `The engine couldn't start: ${error ?? 'unknown error'}`
                    : 'Runs in your browser on the same engine as the app. Nothing is uploaded.'}
              </p>
            </div>
          </div>
        )}
      </div>
    </div>
  )
}
