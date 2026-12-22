import { HardwareButton } from '@openaxe/ui'
import { loopBpm, type LooperAction, type LooperRig, type LooperStatus } from '../../engine/looper'
import { useLoopStore } from '../../looper/loopStore'
import { LoopActivityText } from './LoopActivityText'
import styles from './LooperControls.module.css'
import { LooperReadout } from './LooperReadout'
import { useLooperStatus } from './useLooperStatus'

interface Button {
  action: LooperAction
  label: string
  active?: boolean
  /** Why it does nothing right now, or null. */
  blocked: string | null
}

function buttons(s: LooperStatus): Button[] {
  const armed = s.state === 'armed'
  const empty = s.state === 'empty' || (armed && s.length === 0)
  const recording = s.state === 'recording'
  const overdubbing = s.state === 'overdubbing'
  const noLoop = empty ? 'Record a loop first.' : null
  const changed = [s.halfSpeed && 'Half Speed', s.reverse && 'Reverse']
    .filter(Boolean)
    .join(' and ')
  return [
    {
      action: 'record',
      label: 'Record',
      active: recording || (armed && empty),
      blocked:
        armed && empty
          ? 'Recording starts at the bar. Press Stop to cancel.'
          : empty || recording
            ? null
            : 'Clear the loop to record a new one.',
    },
    {
      action: 'play',
      label: 'Play',
      active: s.state === 'playing' || (armed && !empty),
      blocked: noLoop,
    },
    {
      action: 'overdub',
      label: 'Overdub',
      active: overdubbing,
      blocked: noLoop ?? (changed ? `Turn off ${changed} to overdub.` : null),
    },
    {
      action: 'stop',
      label: 'Stop',
      blocked: armed ? null : (noLoop ?? (s.state === 'stopped' ? 'The loop is stopped.' : null)),
    },
    {
      action: 'undo',
      label: s.canRedo ? 'Redo' : 'Undo',
      blocked: s.canUndo || s.canRedo || overdubbing ? null : 'There is nothing to undo.',
    },
    {
      action: 'clear',
      label: 'Clear',
      blocked: empty && !armed ? 'There is no loop to clear.' : null,
    },
    {
      action: 'halfSpeed',
      label: 'Half Speed',
      active: s.halfSpeed,
      blocked: noLoop ?? (recording ? 'Finish recording first.' : null),
    },
    {
      action: 'reverse',
      label: 'Reverse',
      active: s.reverse,
      blocked: noLoop ?? (recording ? 'Finish recording first.' : null),
    },
    { action: 'once', label: 'Once', active: s.once, blocked: null },
  ]
}

function offGridText({ meter, length }: LooperStatus): string | null {
  if (!meter) return null
  const { numerator, denominator } = meter
  return `This loop is ${loopBpm(meter, length)} BPM in ${numerator}/${denominator}. The tempo is different now, so it no longer lines up with the bar.`
}

/** The Looper's readout and buttons, for the inspector. A footswitch does the same (MIDI Control). */
export function LooperControls({ rig, muted }: { rig: LooperRig; muted: boolean }) {
  const status = useLooperStatus(rig)
  const busy = useLoopStore((s) => s.activity !== null)
  const notice = useLoopStore((s) => s.notice)
  if (!status) return null
  const list = status.maxLength === 0 ? [] : buttons(status)
  return (
    <div className={styles.looper} data-tour="looper-controls">
      <div>
        {/* Always there, so that the panel keeps its height. */}
        <p className={styles.note} aria-live="polite">
          <LooperReadout status={status} muted={muted} size="panel" />
          {busy ? (
            <LoopActivityText />
          ) : status.state === 'empty' && notice ? (
            notice
          ) : (
            ((status.halfSpeed || status.reverse) &&
              list.find((b) => b.action === 'overdub')?.blocked) ||
            (status.offGrid && offGridText(status))
          )}
        </p>
      </div>

      {list.length > 0 && (
        <div className={styles.buttons} role="group" aria-label="Looper">
          {list.map(({ action, label, active, blocked }) => (
            <HardwareButton
              size="small"
              key={action}
              label={label}
              active={active}
              tone="on"
              disabled={blocked !== null}
              focusableWhenDisabled
              title={blocked ?? undefined}
              ariaLabel={blocked ? `${label}. ${blocked}` : undefined}
              onClick={(e) =>
                rig.looperPedal({
                  action,
                  pressed: true,
                  hasRelease: false,
                  timeStamp: e.timeStamp,
                })
              }
            />
          ))}
        </div>
      )}
    </div>
  )
}
