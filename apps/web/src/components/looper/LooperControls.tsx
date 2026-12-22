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

/** What needs saying about the loop, on one line, and in full for the tooltip. */
function messages(status: LooperStatus, list: readonly Button[]): { text: string; full: string } {
  const { state, meter, length, halfSpeed, reverse, offGrid, unsaved } = status
  const blocked = list.find((b) => b.action === 'overdub')?.blocked
  const parts: { short: string; full: string }[] = []
  if ((halfSpeed || reverse) && blocked) {
    parts.push({ short: blocked.replace(/\.$/, ''), full: blocked })
  }
  if (state !== 'recording' && length > 0) {
    if (offGrid) {
      const tempo =
        meter && `${loopBpm(meter, length)} BPM in ${meter.numerator}/${meter.denominator}`
      parts.push({
        short: tempo ? `Off tempo: loop is ${tempo}` : 'Off tempo',
        full: `${tempo ? `This loop is ${tempo}. ` : ''}The tempo is different now, so it no longer lines up with the bar.`,
      })
    }
    if (unsaved) parts.push({ short: 'Not saved', full: 'Not saved.' })
  }
  return {
    text: parts.map((p) => p.short).join(' · '),
    full: parts.map((p) => p.full).join(' '),
  }
}

/** The Looper's readout and buttons, for the inspector. A footswitch does the same (MIDI Control). */
export function LooperControls({ rig, muted }: { rig: LooperRig; muted: boolean }) {
  const status = useLooperStatus(rig)
  const busy = useLoopStore((s) => s.activity !== null)
  const notice = useLoopStore((s) => s.notice)
  if (!status) return null
  const list = status.maxLength === 0 ? [] : buttons(status)
  const said = messages(status, list)
  const missing = status.state === 'empty' ? notice : null
  const title = busy ? undefined : missing || said.full || undefined
  return (
    <div className={styles.looper} data-tour="looper-controls">
      <LooperReadout status={status} muted={muted} title={title}>
        {busy ? <LoopActivityText /> : missing || said.text}
      </LooperReadout>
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
