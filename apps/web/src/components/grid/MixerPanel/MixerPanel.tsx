import { useEffect, useRef, useState, type MouseEvent } from 'react'
import { Fader, HardwareButton, HardwareKnob } from '@openaxe/ui'
import type { GraphRig } from '../../../engine/GraphRig'
import type { EffectParams } from '../../../engine/blocks/Block'
import { measureMixerAlign, type MixerAlignStatus } from '../../../engine/mixerAlign'
import { gainDb, type ParamFieldSchema } from '../../../effects/paramSchema'
import { useMixerSchema } from '../../../effects/useMixerSchema'
import { actionKey } from '../../../midi/actions'
import { useGraphStore } from '../../../state/graphStore'
import { LiveMeter } from '../../global/LiveMeter/LiveMeter'
import { ParamToggle } from '../../global/ParamToggle/ParamToggle'
import styles from './MixerPanel.module.css'

interface Props {
  blockId: string
  rig: GraphRig | null
  values: EffectParams
  setParam: (key: string, value: number) => void
  /** The control armed for MIDI learn, as an actionKey. */
  learningKey: string | undefined
  onOpenMidiMenu: (field: ParamFieldSchema) => (e: MouseEvent) => void
}

/** A channel strip per Mixer input, named after what feeds it, then the output. */
export function MixerPanel({ blockId, rig, values, setParam, learningKey, onOpenMidiMenu }: Props) {
  const mixer = useMixerSchema(blockId)
  if (!mixer) return null

  const renderControl = (key: string) => {
    const field = mixer.schema.find((f) => f.key === key)
    if (!field || field.control === 'select') return null
    const stored = values[key]
    const value = typeof stored === 'number' ? stored : field.defaultValue
    const highlighted =
      !field.disabled && learningKey === actionKey({ kind: 'param', blockId, paramKey: key })
    const openMenu = (e: MouseEvent) => {
      if (field.disabled) e.preventDefault()
      else onOpenMidiMenu(field)(e)
    }
    if (field.control === 'toggle') {
      return (
        <ParamToggle
          key={key}
          compact
          field={field}
          value={value}
          highlighted={highlighted}
          onChange={(v) => setParam(key, v)}
          onContextMenu={openMenu}
        />
      )
    }
    const isPan = key.endsWith('_pan')
    if (isPan || key.endsWith('_delay')) {
      return (
        <HardwareKnob
          key={key}
          // The strip already names the source.
          label={isPan ? 'Pan' : 'Delay'}
          value={value}
          min={field.min}
          max={field.max}
          step={field.step}
          defaultValue={field.defaultValue}
          formatValue={isPan ? formatPan : field.formatValue}
          size={40}
          description={field.description}
          disabled={field.disabled ?? false}
          highlighted={highlighted}
          onChange={(v) => setParam(key, v)}
          onContextMenu={openMenu}
        />
      )
    }
    return (
      <div
        key={key}
        className={`${styles.fader} ${highlighted ? styles.highlighted : ''}`}
        title={field.description}
        onContextMenu={openMenu}
      >
        <Fader
          label={field.label}
          hideLabel
          value={value}
          min={field.min}
          max={field.max}
          step={field.step}
          snapTo={field.defaultValue}
          formatValue={gainDb}
          disabled={field.disabled ?? false}
          onChange={(v) => setParam(key, v)}
        />
      </div>
    )
  }

  return (
    <>
      <div className={styles.strips}>
        {mixer.inputs.map((input, i) => {
          const name = input.sourceLabel ?? `Input ${i + 1}`
          return (
            <div
              key={i}
              role="group"
              aria-label={name}
              className={`${styles.strip} ${input.connected ? '' : styles.unwired}`}
            >
              <span className={styles.name} title={name}>
                {name}
              </span>
              <div className={styles.knobs}>
                {renderControl(`in${i}_pan`)}
                {renderControl(`in${i}_delay`)}
              </div>
              <div className={styles.switches}>
                {renderControl(`in${i}_invert`)}
                {renderControl(`in${i}_mute`)}
                {renderControl(`in${i}_solo`)}
              </div>
              <div className={styles.levels}>
                {renderControl(`in${i}_level`)}
                <LiveMeter
                  analyser={
                    input.connected ? (rig?.getMixerInputAnalyser?.(blockId, i) ?? null) : null
                  }
                />
              </div>
            </div>
          )
        })}
        <div role="group" aria-label="Output" className={`${styles.strip} ${styles.output}`}>
          <span className={styles.name}>Output</span>
          <div className={styles.levels}>
            {renderControl('out_level')}
            <LiveMeter analyser={rig?.getBlockAnalyser(blockId) ?? null} />
          </div>
        </div>
      </div>
      <AlignControl
        key={blockId}
        blockId={blockId}
        rig={rig}
        names={mixer.inputs.map((input, i) => input.sourceLabel ?? `Input ${i + 1}`)}
        connected={mixer.inputs.filter((input) => input.connected).length}
      />
    </>
  )
}

/** Measures the inputs while the player plays, then sets their delay and phase. */
function AlignControl({
  blockId,
  rig,
  names,
  connected,
}: {
  blockId: string
  rig: GraphRig | null
  names: string[]
  connected: number
}) {
  const [status, setStatus] = useState<string | null>(null)
  const running = useRef<AbortController | null>(null)
  const [busy, setBusy] = useState(false)
  // Closing the dialog, or showing another mixer in it, drops the measurement.
  useEffect(() => () => running.current?.abort(), [])

  const align = async () => {
    if (!rig) return
    const control = new AbortController()
    running.current = control
    setBusy(true)
    setStatus(LISTENING)
    let result: MixerAlignStatus
    try {
      result = await measureMixerAlign(rig, blockId, {
        signal: control.signal,
        onState: (state) => setStatus(state === 'listening' ? LISTENING : 'Measuring…'),
      })
    } catch {
      result = { state: 'idle', inputs: [] }
    }
    if (control.signal.aborted) return
    setBusy(false)
    setStatus(describe(result, names))
    if (result.state !== 'done') return
    // One write, so a single undo takes it back.
    useGraphStore.getState().setBlockParams(
      blockId,
      Object.fromEntries(
        result.inputs.flatMap(({ input, delayMs, invert }) => [
          [`in${input}_delay`, Math.round(delayMs * 1000) / 1000],
          [`in${input}_invert`, invert ? 1 : 0],
        ]),
      ),
    )
  }
  const cancel = () => {
    running.current?.abort()
    setBusy(false)
    setStatus(null)
  }

  return (
    <div className={styles.align}>
      <HardwareButton
        size="small"
        label={busy ? 'Cancel' : 'Align'}
        ariaLabel={busy ? 'Cancel aligning' : 'Align inputs'}
        disabled={!rig || connected < 2}
        title="Listens to you play, then sets each input's delay and phase so the paths add up instead of thinning out"
        onClick={() => (busy ? cancel() : void align())}
      />
      <p className={styles.alignStatus} role="status">
        {connected < 2
          ? 'Connect two inputs to line them up.'
          : (status ?? 'Lines up the inputs while you play, so blended paths sound full.')}
      </p>
    </div>
  )
}

const LISTENING = 'Listening… play a few chords.'

function describe({ state, inputs }: MixerAlignStatus, names: string[]): string {
  if (state === 'silent') return 'Heard nothing on two inputs at once. Play while it listens.'
  if (state === 'no-match') return 'The inputs sound too different to line up. Nothing changed.'
  if (state !== 'done') return 'Could not measure: the audio is off or overloaded.'
  const changes = inputs.flatMap(({ input, delayMs, invert }) => {
    const parts = [
      delayMs >= 0.005 ? `delayed ${delayMs.toFixed(2)} ms` : null,
      invert ? 'phase inverted' : null,
    ].filter(Boolean)
    return parts.length > 0 ? [`${names[input]} ${parts.join(', ')}`] : []
  })
  return changes.length > 0 ? `Aligned: ${changes.join('; ')}.` : 'Already in line.'
}

function formatPan(value: number): string {
  const percent = Math.round(Math.abs(value) * 100)
  if (percent === 0) return 'C'
  return `${value < 0 ? 'L' : 'R'}${percent}`
}
