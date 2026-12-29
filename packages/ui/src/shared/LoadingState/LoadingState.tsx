import { useId, type Ref } from 'react'
import { HardwareButton, Spinner } from '../../primitives'
import styles from './LoadingState.module.css'

export type LoadingStepStatus = 'pending' | 'active' | 'done' | 'failed'

export interface LoadingStep {
  id: string
  label: string
  status: LoadingStepStatus
}

export interface LoadingStateProps {
  /** What is happening right now, e.g. "Downloading the AI model". Announced when it changes. */
  message: string
  /** Figures that change often, e.g. "412 MB". Shown under the message, not announced. */
  detail?: string | undefined
  steps?: readonly LoadingStep[] | undefined
  /** 0 to 1, only when it can be measured. Left out: no bar. */
  progress?: number | undefined
  onCancel?: (() => void) | undefined
  cancelLabel?: string | undefined
  className?: string | undefined
  ref?: Ref<HTMLDivElement> | undefined
}

const STEP_MARK: Record<LoadingStepStatus, string> = {
  pending: '',
  active: '',
  done: '✓',
  failed: '!',
}

/**
 * Says what the app is busy with: spinner, live message, steps and a bar.
 * `Dialog` shows it through its `loading` prop; it also works alone in a panel or view.
 */
export function LoadingState({
  message,
  detail,
  steps,
  progress,
  onCancel,
  cancelLabel = 'Cancel',
  className,
  ref,
}: LoadingStateProps) {
  const messageId = useId()
  const percent =
    progress === undefined ? null : Math.round(Math.max(0, Math.min(1, progress)) * 100)

  return (
    <div
      ref={ref}
      className={[styles.root, className].filter(Boolean).join(' ')}
      role="group"
      aria-labelledby={messageId}
      tabIndex={-1}
    >
      <div className={styles.content}>
        <Spinner size="large" className={styles.spinner} />
        <p id={messageId} className={styles.message} role="status">
          {message}
        </p>
        {(percent !== null || detail) && (
          <div className={styles.measure}>
            {percent !== null && (
              <div
                className={styles.track}
                role="progressbar"
                aria-labelledby={messageId}
                aria-valuemin={0}
                aria-valuemax={100}
                aria-valuenow={percent}
              >
                <div className={styles.fill} style={{ inlineSize: `${percent}%` }} />
              </div>
            )}
            <p className={styles.detail}>
              <span>{detail}</span>
              {percent !== null && <span>{percent}%</span>}
            </p>
          </div>
        )}
        {steps && steps.length > 0 && (
          <ol className={styles.steps}>
            {steps.map((step) => (
              <li
                key={step.id}
                className={styles.step}
                data-status={step.status}
                aria-current={step.status === 'active' ? 'step' : undefined}
              >
                <span className={styles.mark} aria-hidden="true">
                  {STEP_MARK[step.status]}
                </span>
                {step.label}
                {(step.status === 'done' || step.status === 'failed') && (
                  <span className={styles.visuallyHidden}>, {step.status}</span>
                )}
              </li>
            ))}
          </ol>
        )}
        {onCancel && <HardwareButton label={cancelLabel} onClick={onCancel} />}
      </div>
    </div>
  )
}
